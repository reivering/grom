// Publik.swift — Sign in with publik, usage counting, and publik API as one provider option.
// Grom runs `await Publik.ensureSignedIn(ui)` when the person picks publik on its first screen. It
//   1. loads or provisions this computer's publik key (POST /api/v1/installs);
//   2. shows Sign in with publik until GET /api/v1/wallet says "claimed" (no other way past it).
//      The sign-in runs inside the app (PublikSignInUI.signIn: a web view in a sheet); no browser opens;
//   3. when usesAI: uses the publik account for AI, with no pay screen (setChoice changes it);
//   4. starts usage counting: app_opened now, active_session every 30 minutes (POST /api/v1/telemetry).
// iPhone changes from publik.swift.md: os "ios", "Tap", no plan page or terminal UI, and an install that has
// signed in once still opens offline (as in publik.rn.md), so downloaded music plays without internet. The key's folder
// stays out of backups, which others may read and which would make two phones one install.
// Cancelling the task of ensureSignedIn is the way back out of it.
import Foundation

/// show(): draw the screen and return the button pressed. When the task is cancelled (the gate saw the sign-in), close it and return nil.
/// open(): for a UI with no window (a command-line tool): open the claim page or top_up_url in the browser.
protocol PublikGateUI: Sendable {
    func show(_ screen: Publik.Screen) async -> String?
    func open(_ url: URL)
}

/// A UI with a window: signIn shows `embedURL` in a web view inside the app's window and returns "done" when the view
/// reaches a path that starts with /embed/done, "closed" when the person closes it. Then no browser opens.
protocol PublikSignInUI: PublikGateUI {
    func signIn(_ embedURL: URL) async -> String
}
extension PublikSignInUI { func open(_ url: URL) {} } // the gate calls signIn(_:) instead; offerPlan calls open only when publik gives no inside page

enum Publik {
    static let appSlug = "grom"
    static let appVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
    /// false: the app calls no model. It still signs in and counts users; it stores no choice.
    static let usesAI = false
    static let origin = ProcessInfo.processInfo.environment["PUBLIK_ORIGIN"] ?? "https://publikhq.com" // PUBLIK_ORIGIN: tests only
    static let defaultBaseURL = "\(origin)/api/v1"
    /// Ask for a tier, or a vendor/model name from GET /api/v1/models; never a bare vendor model name.
    static let models = (fast: "publik-fast", balanced: "publik-balanced", smart: "publik-smart")

    struct Credential: Codable { var key: String; var base_url: String; var install_id: String; var claim_url: String?; var embed_url: String?; var choice: String?; var claimed: Bool? }
    struct Wallet: Sendable { var claimed: Bool; var claimURL: String?; var embedURL: String?; var handle: String?; var planKind: String; var planLabel: String?; var balanceMicros: Int; var topUpURL: String
                              var insideURL: URL? } // plan_embed_url once signed in, else embed_url: read it fresh (its ticket lasts 30 minutes), never store it
    struct Screen: Sendable { let id: String; let title: String; let body: String; let note: String?; let buttons: [(action: String, label: String)] }
    enum Provider { case own(baseURL: String, apiKey: String), publik(baseURL: String, apiKey: String), needsOwnKey }
    struct PublikError: LocalizedError { let message: String; var errorDescription: String? { message } }

    /// PUBLIK_APP_TOKEN, else the bundle resource, else publik-app-token.txt next to the binary (a command-line tool).
    static var appToken: String {
        if let env = ProcessInfo.processInfo.environment["PUBLIK_APP_TOKEN"]?.trimmingCharacters(in: .whitespacesAndNewlines), !env.isEmpty { return env }
        let beside = Bundle.main.executableURL?.deletingLastPathComponent().appendingPathComponent("publik-app-token.txt")
        guard let url = Bundle.main.url(forResource: "publik-app-token", withExtension: "txt") ?? beside, let text = try? String(contentsOf: url, encoding: .utf8) else { return "" }
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    #if arch(arm64)
    static let arch: String? = "arm64"
    #elseif arch(x86_64)
    static let arch: String? = "x64"
    #else
    static let arch: String? = nil
    #endif

    /// ~/Library/Application Support/publik: shared by every publik app.
    static var publikDir: URL { FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("publik") }
    static var credentialURL: URL { publikDir.appendingPathComponent("apps/\(appSlug).json") }

    static func readCredential() -> Credential? {
        guard let data = try? Data(contentsOf: credentialURL), let c = try? JSONDecoder().decode(Credential.self, from: data), isKey(c.key) else { return nil }
        return c
    }
    /// Whether this can be a publik key and nothing more: it goes into a header.
    private static func isKey(_ key: String) -> Bool { key.range(of: "^pk_[A-Za-z0-9_.-]{1,500}\\z", options: .regularExpression) != nil }
    /// Leaves the key's folder, and so every file in it, out of iPhone backups. Grom also calls it at its start, for keys
    /// from before it did this.
    static func keepOutOfBackups() throws {
        var folder = credentialURL.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
    }
    private static func write(_ c: Credential?) throws {
        try keepOutOfBackups()
        try (c.map { try JSONEncoder().encode($0) } ?? Data("{}".utf8)).write(to: credentialURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: credentialURL.path)
    }
    /// Forgets this phone's key, which also stops usage counting. The next sign-in gets a new one, for any account.
    static func signOut() throws { try write(nil) }
    /// The person's answer to the plan screen: "publik", "own_key", or nil to ask again. Settings call it.
    static func setChoice(_ choice: String?) { if var c = readCredential() { c.choice = choice; try? write(c) } }

    /// The key this app uses: the stored choice decides. PUBLIK_API_KEY / PUBLIK_API_BASE_URL override (development).
    static func resolveProvider(userKey: (baseURL: String, apiKey: String)?) -> Provider {
        let env = ProcessInfo.processInfo.environment
        if let key = env["PUBLIK_API_KEY"], !key.isEmpty { return .publik(baseURL: env["PUBLIK_API_BASE_URL"] ?? defaultBaseURL, apiKey: key) }
        if let c = readCredential(), c.choice == "publik" { return .publik(baseURL: c.base_url, apiKey: c.key) }
        if let u = userKey, !u.apiKey.isEmpty { return .own(baseURL: u.baseURL, apiKey: u.apiKey) }
        return .needsOwnKey
    }

    private static func request(_ method: String, _ url: String, body: [String: Any]? = nil, key: String? = nil, timeout: TimeInterval = 20) async throws -> (Int, [String: Any]) {
        var req = URLRequest(url: URL(string: url)!, timeoutInterval: timeout)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "content-type")
        if let key { req.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization") }
        if let body { req.httpBody = try JSONSerialization.data(withJSONObject: body) }
        let (data, response) = try await URLSession.shared.data(for: req)
        return ((response as? HTTPURLResponse)?.statusCode ?? 0, (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:])
    }

    /// POST /api/v1/installs: this computer's publik key. Throws a readable message (URLError when publik is not reachable).
    static func provision() async throws -> Credential {
        let token = appToken
        guard token.hasPrefix("pat_") else { throw PublikError(message: "This build has no publik app token. Ask the developer for a new build.") }
        let prior = readCredential()
        var installID = prior?.install_id ?? UUID().uuidString.lowercased()
        for _ in 0..<2 {
            var fields: [String: Any] = ["app_token": token, "app_slug": appSlug, "app_version": appVersion, "os": "ios", "install_id": installID,
                                         "device_name": "iPhone", "disclosure_version": 1, "dialects": ["chat_completions"]]
            if let arch { fields["arch"] = arch }
            let (status, body) = try await request("POST", "\(origin)/api/v1/installs", body: fields)
            let error = body["error"] as? [String: Any]
            if status == 200 || status == 201, let key = (body["key"] as? String) ?? (status == 200 ? prior?.key : nil), isKey(key) {
                let c = Credential(key: key, base_url: body["base_url"] as? String ?? defaultBaseURL, install_id: body["install_id"] as? String ?? installID,
                                   claim_url: body["claim_url"] as? String, embed_url: body["embed_url"] as? String, choice: prior?.choice, claimed: prior?.claimed)
                try write(c) // the key reaches disk before anything else sees it
                return c
            }
            if status == 200 || error?["type"] as? String == "install_revoked" { installID = UUID().uuidString.lowercased(); continue }
            throw PublikError(message: error?["message"] as? String ?? "publik could not set up this computer (\(status)).")
        }
        throw PublikError(message: "publik could not set up this computer.")
    }

    /// GET /api/v1/wallet: (status, wallet or nil, message). Throws when publik is not reachable.
    static func readWallet(_ key: String) async throws -> (Int, Wallet?, String?) {
        let (status, b) = try await request("GET", "\(origin)/api/v1/wallet", key: key, timeout: 15)
        guard status == 200, let state = b["claim_state"] as? String else { return (status, nil, (b["error"] as? [String: Any])?["message"] as? String) }
        let plan = b["plan"] as? [String: Any]
        return (status, Wallet(claimed: state == "claimed", claimURL: b["claim_url"] as? String, embedURL: b["embed_url"] as? String, handle: (b["account"] as? [String: Any])?["handle"] as? String,
                               planKind: plan?["kind"] as? String ?? "none", planLabel: plan?["label"] as? String, balanceMicros: b["balance_micros"] as? Int ?? 0,
                               topUpURL: b["top_up_url"] as? String ?? "\(origin)/wallet", insideURL: insideURL(b)), nil)
    }

    /// The words of the gate. The same in every publik module. `browser`: the UI has no signIn, so the sign-in opens in the browser.
    static func gateScreen(_ id: String, _ w: Wallet? = nil, note: String? = nil, message: String? = nil, browser: Bool = false) -> Screen {
        if id == "unreachable" { return Screen(id: id, title: "Sign in with publik", body: message ?? "publik is not reachable. Check your connection.", note: note, buttons: [("retry", "Retry")]) }
        if id == "sign_in" {
            let body = browser ? "This app uses your publik account. Tap Sign in with publik, then sign in in your browser. This window continues when you are signed in."
                : "This app uses your publik account. Tap Sign in with publik and sign in here. No browser opens."
            return Screen(id: id, title: "Sign in with publik", body: body, note: note, buttons: [("sign_in", "Sign in with publik")])
        }
        let who = w?.handle.map { "You are signed in as @\($0)." } ?? "You are signed in to publik."
        guard let w, w.planKind != "none" || w.balanceMicros > 0 else {
            return Screen(id: id, title: "Choose how to pay for AI", body: "\(who) This app uses AI. Get a publik plan, or use your own key.", note: note,
                          buttons: [("get_plan", "Get a plan"), ("own_key", "Use my own key")])
        }
        let what = w.planKind == "plan" ? "Your plan: \(w.planLabel ?? "publik")." : "You have publik use ready."
        return Screen(id: id, title: "Connect your plan", body: "\(who) \(what) Connect it to use AI in this app, or use your own key.", note: note,
                      buttons: [("connect", "Connect your plan"), ("own_key", "Use my own key")])
    }

    /// Show a screen; with `until`, poll GET /wallet every 3 s for at most 10 minutes. "done": the poll saw it; "timeout": it did not.
    private static func ask(_ ui: PublikGateUI, _ screen: Screen, key: String = "", until: (@Sendable (Wallet) -> Bool)? = nil) async -> String {
        await withTaskGroup(of: String?.self) { group in
            group.addTask { await ui.show(screen) }
            if let until {
                group.addTask {
                    for _ in 0..<200 { // 200 x 3 s = 10 minutes
                        try? await Task.sleep(nanoseconds: 3_000_000_000)
                        if Task.isCancelled { return nil }
                        if let w = try? await readWallet(key).1, until(w) { return "done" }
                    }
                    return "timeout"
                }
            }
            defer { group.cancelAll() }
            for await result in group { if let result { return result } }
            return "retry"
        }
    }

    /// This iPhone has signed in before. Reads no network, so Grom opens at once, also offline.
    static var signedIn: Bool { readCredential()?.claimed == true }

    /// The gate (see the top of the file). Returns once the person is signed in, or the task is cancelled.
    static func ensureSignedIn(_ ui: PublikGateUI) async {
        var signNote: String?, signPoll = true
        let signedIn: @Sendable (Wallet) -> Bool = { $0.claimed }
        while !Task.isCancelled {
            let envKey = ProcessInfo.processInfo.environment["PUBLIK_API_KEY"].flatMap { $0.isEmpty ? nil : $0 }
            let c: Credential, status: Int, wallet: Wallet?, message: String?
            do {
                if let envKey { c = Credential(key: envKey, base_url: defaultBaseURL, install_id: "") } else if let saved = readCredential() { c = saved } else { c = try await provision() }
                (status, wallet, message) = try await readWallet(c.key)
            } catch {
                if error is URLError, readCredential()?.claimed == true { startTelemetry(); return }
                _ = await ask(ui, gateScreen("unreachable", message: error is URLError ? nil : error.localizedDescription))
                continue
            }
            if status == 401 && envKey == nil { try? write(nil); continue } // a revoked key: provision again
            if wallet == nil, status != 401, status != 403, readCredential()?.claimed == true { startTelemetry(); return } // publik is down
            guard let w = wallet else { _ = await ask(ui, gateScreen("unreachable", message: message)); continue }
            if !w.claimed {
                // A UI with signIn: the sign-in runs inside the app, then the loop reads GET /wallet again. Only a UI with no
                // window (a command-line tool) opens the browser and checks every 3 seconds.
                let web = ui as? any PublikSignInUI, claim = w.claimURL ?? c.claim_url
                let a = await ask(ui, gateScreen("sign_in", w, note: signNote, browser: web == nil), key: c.key, until: web == nil && signPoll ? signedIn : nil)
                let embed = URL(string: w.embedURL ?? c.embed_url ?? claim?.replacingOccurrences(of: "/claim/", with: "/embed/claim/") ?? "")
                if a == "sign_in", let web {
                    if let embed { _ = await web.signIn(embed) } // "done" or "closed": read GET /wallet again
                } else if a == "sign_in", let url = URL(string: claim ?? "\(origin)/wallet") {
                    ui.open(url); signNote = "Waiting for you to sign in in your browser."; signPoll = true
                }
                if a == "timeout" { signNote = "No sign-in after 10 minutes. Tap Sign in with publik to try again."; signPoll = false }
                continue
            }
            if var saved = readCredential(), saved.claimed != true { saved.claimed = true; try? write(saved) }
            startTelemetry()
            return
        }
    }

    /// Builder check, run by the BUILT app: PUBLIK_SELF_TEST=1 makes GromApp print this line and exit.
    static func selfTest() async -> String {
        do {
            let (status, w, message) = try await readWallet(try await provision().key)
            guard w != nil else { throw PublikError(message: message ?? "GET /wallet answered \(status)") }
            return "publik self-test: ok \(appSlug) \(appVersion)"
        } catch is URLError { return "publik self-test: failed: publik is not reachable. Check your connection." }
        catch { return "publik self-test: failed: \(error.localizedDescription)" }
    }

    // ---------- usage counting: /skills/telemetry.md sections 3-5 ----------
    nonisolated(unsafe) private static var telemetryStarted = false

    private static func usageOff() -> Bool {
        let env = ProcessInfo.processInfo.environment
        let dnt = (env["DO_NOT_TRACK"] ?? "").trimmingCharacters(in: .whitespaces).lowercased()
        if !["", "0", "false"].contains(dnt) || ["0", "false", "off"].contains((env["PUBLIK_TELEMETRY"] ?? "").trimmingCharacters(in: .whitespaces).lowercased()) { return true }
        guard let data = try? Data(contentsOf: publikDir.appendingPathComponent("consent.json")),
              let consent = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return false }
        return consent["usage"] as? Bool == false
    }
    /// One random UUID per computer account, shared by every publik app, in <publik dir>/telemetry.json (mode 0600).
    private static let telemetryInstallID: String = {
        let file = publikDir.appendingPathComponent("telemetry.json")
        func saved() -> String? {
            guard let data = try? Data(contentsOf: file), let id = ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["install_id"] as? String,
                  let uuid = UUID(uuidString: id), id.count == 36, Array(id)[14] == "4" else { return nil }
            return uuid.uuidString.lowercased()
        }
        if let id = saved() { return id }
        let fresh = UUID().uuidString.lowercased() // if the file cannot be saved, this ID lasts for this run only
        try? FileManager.default.createDirectory(at: publikDir, withIntermediateDirectories: true)
        let created = ISO8601DateFormatter().string(from: Date())
        let text = Data("{\"install_id\":\"\(fresh)\",\"created_at\":\"\(created)\"}\n".utf8)
        let fd = open(file.path, O_WRONLY | O_CREAT | O_EXCL, 0o600) // never over another app's file
        guard fd >= 0 else { return saved() ?? fresh } // another publik app saved its ID first
        let h = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        h.write(text); try? h.close()
        return fresh
    }()
    private static func sendEvent(_ event: String) async {
        let env = ProcessInfo.processInfo.environment
        func say(_ result: String) { if env["PUBLIK_TELEMETRY_DEBUG"] == "1" { FileHandle.standardError.write(Data("publik-telemetry: \(event) -> \(result)\n".utf8)) } }
        if usageOff() { return say("off (opt-out)") }
        if !signedIn { return say("off (signed out)") }
        let key = env["PUBLIK_API_KEY"] ?? readCredential()?.key
        var body: [String: Any] = ["v": 1, "app": appSlug, "install_id": telemetryInstallID, "event": event, "app_version": appVersion.hasPrefix("v") ? String(appVersion.dropFirst()) : appVersion, "os": "ios"]
        if let arch { body["arch"] = arch }
        do { say(String(try await request("POST", env["PUBLIK_TELEMETRY_URL"] ?? "\(origin)/api/v1/telemetry", body: body, key: key?.hasPrefix("pk_") == true ? key : nil, timeout: 5).0)) }
        catch { say((error as? URLError).map { "\($0.code.rawValue)" } ?? "error") }
    }
    /// Called by ensureSignedIn(). app_opened now, active_session every 30 minutes; never fails the app, never blocks.
    static func startTelemetry() {
        if telemetryStarted { return }
        telemetryStarted = true
        let s = Double(ProcessInfo.processInfo.environment["PUBLIK_TELEMETRY_INTERVAL_SECONDS"] ?? "") ?? 0 // tests only
        let interval = (1...86_400).contains(s) ? s : 1_800
        Task.detached(priority: .background) {
            await sendEvent("app_opened")
            while true { try? await Task.sleep(nanoseconds: UInt64(interval * 1_000_000_000)); await sendEvent("active_session") }
        }
    }

    // ---------- publik API calls ----------
    /// The page to show inside the app, from a 402's `error` or GET /wallet: plan_embed_url (the plans, once signed in; its
    /// ticket lasts 30 minutes, so read it fresh, never from storage), else embed_url (the sign-in, which offers the plans too).
    static func insideURL(_ e: [String: Any]?) -> URL? {
        for (field, path) in [("plan_embed_url", "/embed/plan/"), ("embed_url", "/embed/claim/")] {
            if let s = e?[field] as? String, s.hasPrefix(origin), s.dropFirst(origin.count).hasPrefix(path) { return URL(string: s) } // only a publik page
        }
        return nil
    }
}
