// The publik gate drawn in Grom's own window: screens as HTML in the webview, button presses back over IPC,
// and the sign-in page (embed_url) loaded in the same webview until it reaches /embed/done.
use crate::publik::{GateUi, Screen};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::Arc;
use std::time::Duration;
use tao::event_loop::EventLoopProxy;

/// What the gate thread asks the event loop to put in the webview.
pub enum View { Html(String), Url(String) }
/// Sent on the channel when the sign-in page has finished loading /embed/done.
pub const DONE: &str = "__publik_done__";

pub struct WindowGate { pub proxy: EventLoopProxy<View>, pub rx: Receiver<String> }

fn esc(s: &str) -> String { s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;") }

impl GateUi for WindowGate {
    fn show(&mut self, s: &Screen, done: Arc<AtomicBool>) -> Option<&'static str> {
        let buttons: String = s.buttons.iter()
            .map(|(id, label)| format!(r#"<button onclick="window.ipc.postMessage('{id}')">{}</button>"#, esc(label))).collect();
        let note = s.note.map(|n| format!("<p class=n>{}</p>", esc(n))).unwrap_or_default();
        let _ = self.proxy.send_event(View::Html(format!(
            r#"<!doctype html><meta charset=utf-8><style>body{{margin:0;height:100vh;display:grid;place-items:center;background:#000;color:#fff;font:16px system-ui,sans-serif}}main{{max-width:420px;padding:24px;text-align:center}}h1{{font-size:24px}}p{{color:#aaa;line-height:1.5}}.n{{color:#777;font-size:14px}}button{{margin:8px;padding:12px 24px;border:0;border-radius:999px;background:#fff;color:#000;font:600 15px system-ui,sans-serif;cursor:pointer}}</style><main><h1>{}</h1><p>{}</p>{note}{buttons}</main>"#,
            esc(s.title), esc(&s.body))));
        loop {
            match self.rx.recv_timeout(Duration::from_millis(200)) {
                // Only ids of this screen's buttons count; anything else posted to IPC is ignored.
                Ok(id) => if let Some((id, _)) = s.buttons.iter().find(|(b, _)| *b == id) { return Some(id) },
                Err(RecvTimeoutError::Timeout) => if done.load(Ordering::SeqCst) { return None },
                Err(RecvTimeoutError::Disconnected) => std::process::exit(0), // the window is gone
            }
        }
    }
    fn open_url(&mut self, _url: &str) {} // sign_in is always there, so the gate never opens the browser
    fn sign_in(&mut self) -> Option<Box<dyn FnOnce(&str) -> &'static str + '_>> {
        Some(Box::new(|url: &str| {
            let _ = self.proxy.send_event(View::Url(url.to_string()));
            loop {
                match self.rx.recv() {
                    Ok(m) if m == DONE => return "done",
                    Ok(_) => {}
                    Err(_) => std::process::exit(0),
                }
            }
        }))
    }
}
