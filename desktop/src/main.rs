#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod downloads;
mod gate;
mod publik;

use include_dir::{Dir, include_dir};
use std::borrow::Cow;
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    window::WindowBuilder,
};
use wry::{
    WebContext, WebViewBuilder,
    http::{Method, Request, Response, header::CONTENT_TYPE},
};

static WEB_DIST: Dir<'_> = include_dir!("$CARGO_MANIFEST_DIR/../web/dist");

fn serve_asset(path: &str) -> Response<Cow<'static, [u8]>> {
    let trimmed = path.trim_start_matches('/').split('?').next().unwrap_or("");
    let lookup = if trimmed.is_empty() {
        "index.html"
    } else {
        trimmed
    };

    let file = WEB_DIST
        .get_file(lookup)
        .or_else(|| WEB_DIST.get_file("index.html"));

    match file {
        Some(f) => {
            let mime = mime_guess::from_path(f.path())
                .first_or_octet_stream()
                .to_string();
            Response::builder()
                .status(200)
                .header(CONTENT_TYPE, mime)
                .body(Cow::Borrowed(f.contents()))
                .expect("valid response")
        }
        None => Response::builder()
            .status(404)
            .header(CONTENT_TYPE, "text/plain")
            .body(Cow::Borrowed(b"Not found".as_slice()))
            .expect("valid 404"),
    }
}

/// Playing with a publik account: the backend runs inside the app, so no server is needed.
fn start_local(library_db: &std::path::Path) -> Response<Cow<'static, [u8]>> {
    if !publik::signed_in() {
        return Response::builder().status(401).body(Cow::Borrowed(b"Sign in with publik first".as_slice())).expect("valid 401");
    }
    publik::start_telemetry();
    answer(grom_backend::local_backend(&library_db.to_string_lossy()))
}

fn answer(result: Result<String, String>) -> Response<Cow<'static, [u8]>> {
    let (status, body) = match result {
        Ok(json) => (200, json),
        Err(e) => (500, e),
    };
    Response::builder()
        .status(status)
        .header(CONTENT_TYPE, "application/json")
        .body(Cow::Owned(body.into_bytes()))
        .expect("valid response")
}

/// A request that only a script of Grom's own page can make. A picture or a link asks with GET and
/// without headers, whatever address somebody gave it.
fn is_from_page(req: &Request<Vec<u8>>) -> bool {
    req.method() == Method::POST && req.headers().contains_key("x-grom")
}

/// Whether a page of this address is Grom's own, and not publik's.
fn is_home(page: &str) -> bool {
    page.starts_with(gate::HOME.trim_end_matches("index.html"))
}

#[cfg(unix)]
fn close_to_others(folder: &std::path::Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o700));
}

fn main() {
    if std::env::var_os("PUBLIK_SELF_TEST").is_some() {
        println!("{}", publik::self_test());
        return;
    }
    // WebKitGTK's DMA-BUF renderer leaves old pixels on screen on this setup (Hyprland, Intel
    // + DisplayLink): the closed lyrics header over the sidebar, the last song in the player bar.
    // It only felt laggy while the lyrics view had a 95px CSS blur, which is gone now.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        // SAFETY: set before any other thread starts.
        unsafe { std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1") };
    }
    let event_loop = EventLoopBuilder::<gate::View>::with_user_event().build();
    // The page asks for Sign in with publik with a message; the gate thread draws it in the webview.
    let (gate_tx, gate_rx) = std::sync::mpsc::channel::<String>();
    let proxy = event_loop.create_proxy();
    std::thread::spawn(move || gate::WindowGate { proxy, rx: gate_rx, opened: false }.run());

    let window = WindowBuilder::new()
        .with_title("Grom")
        .with_inner_size(LogicalSize::new(1280.0, 800.0))
        .with_min_inner_size(LogicalSize::new(820.0, 560.0))
        // No GTK title bar on Linux: the window manager (e.g. Hyprland) handles windows.
        .with_decorations(!cfg!(target_os = "linux"))
        .build(&event_loop)
        .expect("Failed to create window");

    let data_dir = dirs::data_local_dir()
        .unwrap_or_else(|| std::path::PathBuf::from("."))
        .join("grom-desktop");
    let _ = std::fs::create_dir_all(&data_dir);
    // The library and what the page stores, sign-ins included.
    #[cfg(unix)]
    close_to_others(&data_dir);
    let downloads_dir = data_dir.join("downloads");
    let library_db = data_dir.join("library.db");
    // Linux: WebKitGTK can't play blob: audio, so downloads live on disk and play from a
    // private loopback server (see downloads.rs). Other platforms keep them in IndexedDB.
    let disk_base = if cfg!(target_os = "linux") {
        downloads::start_http(downloads_dir.clone())
    } else {
        None
    };
    let init_script = match &disk_base {
        Some(base) => format!("window.__TAURI__ = {{ gromDesktop: true }}; window.__GROM_DL_BASE__ = {base:?};"),
        None => "window.__TAURI__ = { gromDesktop: true };".to_string(),
    } + gate::CLOSE_BUTTON;
    let mut web_context = WebContext::new(Some(data_dir));

    let builder = WebViewBuilder::with_web_context(&mut web_context)
        .with_background_color((0, 0, 0, 255))
        .with_initialization_script(&init_script)
        .with_custom_protocol("grom".into(), {
          move |_id, req| {
            if req.uri().path().starts_with(downloads::PREFIX) {
                downloads::handle(&downloads_dir, &req)
            } else if req.uri().path() == "/__local" {
                start_local(&library_db)
            } else if req.uri().path() == "/__signout" && is_from_page(&req) {
                answer(publik::sign_out().map(|()| "{}".into()))
            } else {
                serve_asset(req.uri().path())
            }
          }
        })
        .with_url(gate::HOME)
        .with_ipc_handler({
            let tx = gate_tx.clone();
            move |req| {
                // Grom's page starts the sign-in; the screens and publik's page only answer it.
                if req.body() != gate::START || is_home(&req.uri().to_string()) {
                    let _ = tx.send(req.into_body());
                }
            }
        })
        .with_on_page_load_handler(move |event, url| {
            if matches!(event, wry::PageLoadEvent::Finished) && url.starts_with("https://publikhq.com/embed/done") {
                let _ = gate_tx.send(gate::DONE.into());
            }
        })
        // Links the app opens in a new window (e.g. "Open in Spotify") go to the system browser.
        .with_new_window_req_handler(|url| {
            if url.starts_with("https://") || url.starts_with("http://") {
                publik::open_in_browser(&url);
            }
            false
        })
        .with_devtools(cfg!(debug_assertions));

    // On Linux, attach to tao's GTK container: works on both Wayland and X11
    // (building from a raw window handle only works on X11).
    #[cfg(target_os = "linux")]
    let webview = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        builder
            .build_gtk(window.default_vbox().expect("GTK container"))
            .expect("Failed to create WebView")
    };
    #[cfg(not(target_os = "linux"))]
    let webview = builder.build(&window).expect("Failed to create WebView");

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match &event {
            Event::UserEvent(gate::View::Html(html)) => { let _ = webview.load_html(html); }
            Event::UserEvent(gate::View::Url(url)) => { let _ = webview.load_url(url); }
            _ => {}
        }
        if let Event::WindowEvent {
            event: WindowEvent::CloseRequested,
            ..
        } = event
        {
            *control_flow = ControlFlow::Exit;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pictures_and_links_control_nothing() {
        let req = |method: Method, header: &str| Request::builder().method(method).header(header, "1").body(vec![]).unwrap();
        assert!(is_from_page(&req(Method::POST, "X-Grom")));
        assert!(!is_from_page(&req(Method::GET, "X-Grom")));
        assert!(!is_from_page(&req(Method::POST, "Accept")));
    }

    #[test]
    fn only_groms_page_starts_the_sign_in() {
        assert!(is_home(gate::HOME));
        for page in ["https://publikhq.com/embed/done", "about:blank", "grom://localhost.evil.example/", "http://grom.localhost.evil/"] {
            assert!(!is_home(page), "{page}");
        }
    }
}
