// The publik gate drawn in Grom's own window: screens as HTML in the webview, button presses back over IPC,
// and the sign-in page (embed_url) loaded in the same webview until it reaches /embed/done.
use crate::publik::{self, GateUi, Screen};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::Arc;
use std::time::Duration;
use tao::event_loop::EventLoopProxy;

/// What the gate thread asks the event loop to put in the webview.
pub enum View { Html(String), Url(String) }
/// Sent on the channel when the sign-in page has finished loading /embed/done.
pub const DONE: &str = "__publik_done__";
/// Sent when the person picks publik on Grom's first screen (web/src/api.ts, startLocalMode).
pub const START: &str = "__publik_start__";
/// Grom's own page. WebView2 has no custom schemes: wry serves them at this address there, but load_url does not translate.
pub const HOME: &str = if cfg!(windows) { "http://grom.localhost/index.html" } else { "grom://localhost/index.html" };
/// publik's page fills the window, so it gets a way back. Nothing of its session stays: after signing out of Grom, the next
/// sign-in can be another account.
pub const CLOSE_BUTTON: &str = r#"
if (location.hostname === 'publikhq.com' && window.top === window) addEventListener('DOMContentLoaded', () => {
  const forget = () => document.cookie.split('; ').forEach((c) => { document.cookie = c.split('=')[0] + '=; Max-Age=0; Path=/'; });
  if (location.pathname.startsWith('/embed/done')) forget();
  const b = document.createElement('button');
  b.textContent = 'Close';
  b.style.cssText = 'position:fixed;top:16px;right:16px;z-index:2147483647;padding:8px 18px;border:0;border-radius:999px;background:#fff;color:#000;font:600 14px system-ui,sans-serif;box-shadow:0 0 0 1px #0003;cursor:pointer';
  b.onclick = () => { forget(); window.ipc.postMessage('__publik_done__'); };
  document.body.append(b);
});"#;

pub struct WindowGate { pub proxy: EventLoopProxy<View>, pub rx: Receiver<String>, pub opened: bool }

impl WindowGate {
    /// Runs the gate each time it is asked for, then shows Grom again, signed in or not.
    pub fn run(mut self) {
        while let Ok(m) = self.rx.recv() {
            if m != START { continue; }
            self.opened = false;
            publik::ensure_signed_in(&mut self);
            let _ = self.proxy.send_event(View::Url(HOME.into()));
        }
    }
}

fn esc(s: &str) -> String { s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;") }

impl GateUi for WindowGate {
    fn show(&mut self, s: &Screen, done: Arc<AtomicBool>) -> Option<&'static str> {
        // The person has just pressed Sign in with publik on Grom's own screen: do not ask twice.
        if s.id == "sign_in" && !std::mem::replace(&mut self.opened, true) { return Some("sign_in"); }
        let buttons: String = s.buttons.iter()
            .map(|(id, label)| format!(r#"<button onclick="window.ipc.postMessage('{id}')">{}</button>"#, esc(label))).collect();
        let note = s.note.map(|n| format!("<p class=n>{}</p>", esc(n))).unwrap_or_default();
        let _ = self.proxy.send_event(View::Html(format!(
            r#"<!doctype html><meta charset=utf-8><style>body{{margin:0;height:100vh;display:grid;place-items:center;background:#000;color:#fff;font:16px system-ui,sans-serif}}main{{max-width:420px;padding:24px;text-align:center}}h1{{font-size:24px}}p{{color:#aaa;line-height:1.5}}.n{{color:#777;font-size:14px}}button{{margin:8px;padding:12px 24px;border:0;border-radius:999px;background:#fff;color:#000;font:600 15px system-ui,sans-serif;cursor:pointer}}.b{{background:none;color:#aaa}}</style><main><h1>{}</h1><p>{}</p>{note}{buttons}<br><button class=b onclick="window.ipc.postMessage('back')">Back</button></main>"#,
            esc(s.title), esc(&s.body))));
        loop {
            match self.rx.recv_timeout(Duration::from_millis(200)) {
                // Only ids of this screen's buttons count; anything else posted to IPC is ignored.
                Ok(id) if id == "back" => return Some("back"),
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
