#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use include_dir::{Dir, include_dir};
use std::borrow::Cow;
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoop},
    window::WindowBuilder,
};
use wry::{
    WebContext, WebViewBuilder,
    http::{Response, header::CONTENT_TYPE},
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

fn main() {
    let event_loop = EventLoop::new();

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
    let mut web_context = WebContext::new(Some(data_dir));

    let builder = WebViewBuilder::with_web_context(&mut web_context)
        .with_background_color((0, 0, 0, 255))
        .with_initialization_script("window.__TAURI__ = { gromDesktop: true };")
        .with_custom_protocol("grom".into(), |_id, req| serve_asset(req.uri().path()))
        .with_url("grom://localhost/index.html")
        .with_devtools(cfg!(debug_assertions));

    // On Linux, attach to tao's GTK container: works on both Wayland and X11
    // (building from a raw window handle only works on X11).
    #[cfg(target_os = "linux")]
    let _webview = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        builder
            .build_gtk(window.default_vbox().expect("GTK container"))
            .expect("Failed to create WebView")
    };
    #[cfg(not(target_os = "linux"))]
    let _webview = builder.build(&window).expect("Failed to create WebView");

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        if let Event::WindowEvent {
            event: WindowEvent::CloseRequested,
            ..
        } = event
        {
            *control_flow = ControlFlow::Exit;
        }
    });
}
