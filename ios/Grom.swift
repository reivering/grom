// Grom for iPhone: the web UI in a web view, and the publik sign-in when the person picks it.
import AVFoundation
import SwiftUI
import UniformTypeIdentifiers
import WebKit

/// The built-in backend (backend/src/lib.rs): JSON with its address, or an error text.
@_silgen_name("grom_local_backend") private func gromLocalBackend(_ dbPath: UnsafePointer<CChar>) -> UnsafePointer<CChar>

/// Playing with a publik account: the backend runs inside the app, so no server is needed.
enum LocalBackend {
    private static let queue = DispatchQueue(label: "lol.cyril.grom.backend")
    private static var used = false // only on `queue`
    static func start(_ done: @escaping @Sendable (String) -> Void) { queue.async { used = true; done(call()) } }
    /// iOS closes the sockets of a suspended app, and another app may have taken the port meanwhile. So the backend may
    /// come back at a new address with a new token, which the page must have before it asks for anything.
    static func resume(_ done: @escaping @Sendable (String) -> Void) { queue.async { if used { done(call()) } } }
    private static func call() -> String {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return String(cString: gromLocalBackend(dir.appendingPathComponent("library.db").path))
    }
}

@main struct GromApp: App {
    @StateObject private var gate = GateModel()
    @Environment(\.scenePhase) private var phase
    init() {
        try? AVAudioSession.sharedInstance().setCategory(.playback) // plays in the background and with the silent switch on
        try? Publik.keepOutOfBackups()
    }

    var body: some Scene {
        WindowGroup {
            ZStack {
                Color.black.ignoresSafeArea()
                GromWebView(gate: gate).ignoresSafeArea(.keyboard)
                if gate.isOpen { Color.black.ignoresSafeArea(); GateView(gate: gate) }
            }
            .preferredColorScheme(.dark)
            .task { if ProcessInfo.processInfo.environment["PUBLIK_SELF_TEST"] != nil { print(await Publik.selfTest()); exit(0) } }
            // The page behind the sync QR code (sync/worker.js) opens grom://sync/CODE. Only what follows # differs from
            // the page that is open: it and the music stay.
            .onOpenURL { url in
                let code = url.lastPathComponent
                guard url.host == "sync", code.range(of: "^[0-9A-Z]{4}(-[0-9A-Z]{4}){4}\\z", options: .regularExpression) != nil else { return }
                if let link = URL(string: "grom://localhost/index.html#sync=\(code)") { gate.web?.load(URLRequest(url: link)) }
            }
            .onChange(of: phase) {
                guard $0 == .active else { return }
                LocalBackend.resume { reply in
                    guard reply.hasPrefix("{") else { return }
                    DispatchQueue.main.async { gate.web?.evaluateJavaScript("window.__gromLocal?.(\(reply)); null") }
                }
            }
        }
    }
}

// ---------- Sign in with publik ----------
@MainActor final class GateModel: ObservableObject, PublikSignInUI {
    @Published var isOpen = false
    @Published var screen: Publik.Screen?
    @Published var signInURL: URL?
    weak var web: WKWebView?
    private var run: Task<Void, Never>?
    private var opened = false // the sign-in page has been shown
    private var pick: CheckedContinuation<String?, Never>?
    private var signInEnd: CheckedContinuation<String, Never>?

    /// `done` runs when the person is signed in or went back.
    func open(_ done: @escaping @MainActor () -> Void) {
        guard run == nil else { return }
        (isOpen, opened) = (true, false)
        run = Task { await Publik.ensureSignedIn(self); run = nil; isOpen = false; screen = nil; done() }
    }
    func back() { run?.cancel(); press("back") }

    func show(_ s: Publik.Screen) async -> String? {
        if Task.isCancelled { return nil }
        // The person has just pressed Sign in with publik on Grom's own screen: do not ask twice.
        if s.id == "sign_in", !opened { opened = true; return "sign_in" }
        return await withCheckedContinuation { c in pick?.resume(returning: nil); screen = s; pick = c }
    }
    func press(_ action: String) { pick?.resume(returning: action); pick = nil }
    func signIn(_ embedURL: URL) async -> String {
        await withCheckedContinuation { c in signInEnd?.resume(returning: "closed"); signInEnd = c; signInURL = embedURL }
    }
    func endSignIn(_ result: String) { signInEnd?.resume(returning: result); signInEnd = nil; signInURL = nil }
}

struct GateView: View {
    @ObservedObject var gate: GateModel
    var body: some View {
        VStack(spacing: 16) {
            if let s = gate.screen {
                Text(s.title).font(.title2.bold())
                Text(s.body).foregroundStyle(.secondary)
                if let note = s.note { Text(note).font(.footnote).foregroundStyle(.secondary) }
                ForEach(s.buttons, id: \.action) { b in
                    Button(b.label) { gate.press(b.action) }
                        .font(.headline).foregroundStyle(.black).padding(.horizontal, 28).padding(.vertical, 14).background(.white, in: Capsule())
                }
            } else {
                ProgressView()
            }
            Button("Back") { gate.back() }.foregroundStyle(.secondary).padding(.top, 4)
        }
        .multilineTextAlignment(.center).padding(32).frame(maxWidth: 480)
        .fullScreenCover(isPresented: Binding(get: { gate.signInURL != nil }, set: { if !$0 { gate.endSignIn("closed") } })) {
            NavigationStack {
                if let url = gate.signInURL {
                    SignInView(url: url, end: gate.endSignIn)
                        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { gate.endSignIn("closed") } } }
                }
            }
        }
    }
}

/// publik's sign-in page: nothing is kept after it closes, and it opens no other window or app.
struct SignInView: UIViewRepresentable {
    let url: URL
    let end: (String) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(end: end) }
    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        view.load(URLRequest(url: url))
        return view
    }
    func updateUIView(_ view: WKWebView, context: Context) {}

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate {
        let end: (String) -> Void
        init(end: @escaping (String) -> Void) { self.end = end }
        func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            ["https", "http", "about", "blob", "data"].contains(action.request.url?.scheme ?? "") ? .allow : .cancel
        }
        func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
            if let url = view.url?.absoluteString, url.hasPrefix("\(Publik.origin)/embed/done") { end("done") }
        }
    }
}

// ---------- Grom ----------
struct GromWebView: UIViewRepresentable {
    static let home = URLRequest(url: URL(string: "grom://localhost/index.html")!)
    let gate: GateModel
    func makeCoordinator() -> Coordinator { Coordinator(gate: gate) }
    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(context.coordinator, forURLScheme: "grom")
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = [] // the next song starts without a tap
        // __TAURI__ is how the web UI knows it is in an app. maximum-scale stops the zoom when a text box gets focus.
        config.userContentController.addUserScript(WKUserScript(source: """
            window.__TAURI__ = {};
            document.addEventListener('DOMContentLoaded', () => {
              document.querySelector('meta[name=viewport]').content += ', maximum-scale=1';
            });
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let view = WKWebView(frame: .zero, configuration: config)
        view.isOpaque = false
        view.backgroundColor = .black
        view.scrollView.bounces = false
        view.scrollView.contentInsetAdjustmentBehavior = .never // SwiftUI already keeps it inside the safe area
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        gate.web = view
        view.load(Self.home)
        return view
    }
    func updateUIView(_ view: WKWebView, context: Context) {}

    @MainActor final class Coordinator: NSObject, WKURLSchemeHandler, WKNavigationDelegate, WKUIDelegate {
        private let gate: GateModel
        init(gate: GateModel) { self.gate = gate }
        private var tasks: Set<ObjectIdentifier> = [] // answers still owed to the page
        private let www = Bundle.main.resourceURL!.appendingPathComponent("www").standardizedFileURL

        func webView(_ view: WKWebView, start task: any WKURLSchemeTask) {
            let url = task.request.url!
            if url.path == "/__local", !Publik.signedIn {
                return answer(task, 401, "Sign in with publik first")
            }
            // A cover can have any address, this one too. A picture can't make a POST with a header.
            if url.path == "/__signout", task.request.httpMethod == "POST", task.request.value(forHTTPHeaderField: "X-Grom") != nil {
                do { try Publik.signOut(); return answer(task, 200, "{}") } catch { return answer(task, 500, error.localizedDescription) }
            }
            if url.path == "/__local" {
                Publik.startTelemetry()
                tasks.insert(ObjectIdentifier(task))
                LocalBackend.start { reply in
                    DispatchQueue.main.async {
                        guard self.tasks.remove(ObjectIdentifier(task)) != nil else { return } // the page went away
                        self.answer(task, reply.hasPrefix("{") ? 200 : 500, reply)
                    }
                }
                return
            }
            var file = www.appendingPathComponent(url.path).standardizedFileURL
            if !file.path.hasPrefix(www.path + "/") || !FileManager.default.fileExists(atPath: file.path) { file = www.appendingPathComponent("index.html") }
            guard let data = try? Data(contentsOf: file) else { return task.didFailWithError(URLError(.fileDoesNotExist)) }
            let type = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
            task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": type, "Content-Length": String(data.count)])!)
            task.didReceive(data)
            task.didFinish()
        }
        private func answer(_ task: any WKURLSchemeTask, _ status: Int, _ body: String) {
            task.didReceive(HTTPURLResponse(url: task.request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": status == 200 ? "application/json" : "text/plain", "Cache-Control": "no-store"])!)
            task.didReceive(Data(body.utf8))
            task.didFinish()
        }
        func webView(_ view: WKWebView, stop task: any WKURLSchemeTask) { tasks.remove(ObjectIdentifier(task)) }

        // iOS ends the page's process when memory is short; without this the app comes back blank.
        func webViewWebContentProcessDidTerminate(_ view: WKWebView) { view.reload() }

        func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let url = action.request.url, action.targetFrame?.isMainFrame == true else { return .allow }
            if url.scheme == "grom" {
                guard url.path == "/__publik" else { return .allow }
                gate.open { view.load(GromWebView.home) }
                return .cancel
            }
            openOutside(url)
            return .cancel
        }
        func webView(_ view: WKWebView, createWebViewWith config: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let url = action.request.url { openOutside(url) }
            return nil
        }
        private func openOutside(_ url: URL) {
            if ["https", "http"].contains(url.scheme) { UIApplication.shared.open(url) }
        }

        // Without this, window.confirm() always answers no and nothing can be deleted.
        func webView(_ view: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor (Bool) -> Void) {
            guard let root = view.window?.rootViewController else { return completionHandler(false) }
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
            root.present(alert, animated: true)
        }
    }
}
