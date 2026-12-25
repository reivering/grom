//! Takes connections: optional TLS, limits on how many and how slow, and who is on the other end.

use std::{
    collections::{HashMap, VecDeque},
    convert::Infallible,
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{
    Router,
    body::Body,
    extract::FromRequestParts,
    http::{HeaderMap, request::Parts},
};
use hyper_util::rt::{TokioIo, TokioTimer};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::TcpListener,
    sync::Semaphore,
};
use tokio_rustls::{
    TlsAcceptor,
    rustls::{
        self,
        pki_types::{CertificateDer, PrivateKeyDer, pem::PemObject},
    },
};
use tower::ServiceExt;
use tower_http::timeout::TimeoutBody;

/// Connections open at the same time, together and from one address. A browser opens about 6.
const MAX_CONNECTIONS: usize = 1024;
const MAX_PER_ADDRESS: usize = 128;
/// To send the start of a request, also the next one on a connection that stays open.
const HEADER_TIMEOUT: Duration = Duration::from_secs(30);
const TLS_TIMEOUT: Duration = Duration::from_secs(10);
/// Between two pieces of what somebody sends.
const BODY_TIMEOUT: Duration = Duration::from_secs(20);

/// Ports of the last connections that reached this backend, to check that an address is still ours.
pub type Seen = Arc<Mutex<VecDeque<u16>>>;

/// The other end of a connection.
#[derive(Clone, Copy)]
struct Peer {
    ip: IpAddr,
    /// A reverse proxy whose word on who it speaks for counts.
    proxy: bool,
}

/// Who a request comes from, as something to count by. One home gets a whole IPv6 /64.
pub struct ClientAddress(pub String);

impl<S: Send + Sync> FromRequestParts<S> for ClientAddress {
    type Rejection = Infallible;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, Infallible> {
        let ip = parts.extensions.get::<Peer>().map(|peer| {
            Some(peer).filter(|p| p.proxy).and_then(|_| forwarded_for(&parts.headers)).unwrap_or(peer.ip)
        });
        Ok(Self(ip.map_or("unknown".into(), address_key)))
    }
}

/// The last address in the list: the one the proxy itself added. The rest came with the request.
fn forwarded_for(headers: &HeaderMap) -> Option<IpAddr> {
    headers.get_all("x-forwarded-for").iter().next_back()?.to_str().ok()?.rsplit(',').next()?.trim().parse().ok()
}

fn address_key(ip: IpAddr) -> String {
    match ip.to_canonical() {
        IpAddr::V4(ip) => ip.to_string(),
        IpAddr::V6(ip) => {
            let s = ip.segments();
            format!("{:x}:{:x}:{:x}:{:x}::/64", s[0], s[1], s[2], s[3])
        }
    }
}

/// Reads a certificate chain and its key.
pub fn tls(cert: &str, key: &str) -> Result<TlsAcceptor, String> {
    let certs = CertificateDer::pem_file_iter(cert)
        .and_then(Iterator::collect::<Result<Vec<_>, _>>)
        .map_err(|e| format!("GROM_TLS_CERT ({cert}): {e}"))?;
    if certs.is_empty() {
        return Err(format!("GROM_TLS_CERT ({cert}): no certificate in it"));
    }
    let key = PrivateKeyDer::from_pem_file(key).map_err(|e| format!("GROM_TLS_KEY ({key}): {e}"))?;
    // Its successor needs a C compiler and cmake for every platform the apps are built for.
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut config = rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .and_then(|c| c.with_no_client_auth().with_single_cert(certs, key))
        .map_err(|e| format!("TLS certificate and key: {e}"))?;
    config.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok(TlsAcceptor::from(Arc::new(config)))
}

/// One connection of an address; dropping it makes room for another.
struct Place {
    ip: String,
    open: Arc<Mutex<HashMap<String, usize>>>,
}

impl Place {
    fn take(ip: IpAddr, open: &Arc<Mutex<HashMap<String, usize>>>) -> Option<Self> {
        let ip = address_key(ip);
        let mut counts = open.lock().unwrap_or_else(|e| e.into_inner());
        let n = counts.entry(ip.clone()).or_default();
        if *n >= MAX_PER_ADDRESS {
            return None;
        }
        *n += 1;
        Some(Self { ip, open: open.clone() })
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        let mut counts = self.open.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(n) = counts.get_mut(&self.ip) {
            *n -= 1;
            if *n == 0 {
                counts.remove(&self.ip);
            }
        }
    }
}

/// Answers until the runtime stops. `proxies`: besides this machine itself, the reverse proxies
/// in front of the server, which many people share.
pub async fn serve(listener: TcpListener, tls: Option<TlsAcceptor>, app: Router, proxies: Vec<IpAddr>, seen: Seen) {
    let all = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    let open = Arc::default();
    loop {
        let (stream, addr) = match listener.accept().await {
            Ok(accepted) => accepted,
            Err(e) => {
                // Out of file descriptors, or a connection that was gone already.
                tracing::debug!("accept: {e}");
                tokio::time::sleep(Duration::from_millis(50)).await;
                continue;
            }
        };
        remember(&seen, addr);
        let ip = addr.ip().to_canonical();
        let proxy = ip.is_loopback() || proxies.contains(&ip);
        let Ok(room) = all.clone().try_acquire_owned() else { continue };
        let place = Place::take(ip, &open);
        if place.is_none() && !proxy {
            continue;
        }
        let _ = stream.set_nodelay(true);
        let (app, tls) = (app.clone(), tls.clone());
        tokio::spawn(async move {
            let _held = (room, place);
            let peer = Peer { ip, proxy };
            match tls {
                None => answer(stream, app, peer).await,
                Some(tls) => {
                    if let Ok(Ok(stream)) = tokio::time::timeout(TLS_TIMEOUT, tls.accept(stream)).await {
                        answer(stream, app, peer).await;
                    }
                }
            }
        });
    }
}

async fn answer(stream: impl AsyncRead + AsyncWrite + Unpin, app: Router, peer: Peer) {
    let service = hyper::service::service_fn(move |req: hyper::Request<hyper::body::Incoming>| {
        let mut req = req.map(|body| Body::new(TimeoutBody::new(BODY_TIMEOUT, body)));
        req.extensions_mut().insert(peer);
        app.clone().oneshot(req)
    });
    // An error here is a client that went away or took too long.
    let _ = hyper::server::conn::http1::Builder::new()
        .timer(TokioTimer::new())
        .header_read_timeout(HEADER_TIMEOUT)
        .serve_connection(TokioIo::new(stream), service)
        .await;
}

fn remember(seen: &Seen, addr: SocketAddr) {
    let mut seen = seen.lock().unwrap_or_else(|e| e.into_inner());
    if seen.len() >= 64 {
        seen.pop_front();
    }
    seen.push_back(addr.port());
}

/// Whether what answers on `addr` is the backend that fills `seen`, and not another program that
/// took the port. Says nothing to whoever is there.
pub fn is_ours(addr: SocketAddr, seen: &Seen) -> bool {
    let wait = Duration::from_millis(500);
    let Ok(probe) = std::net::TcpStream::connect_timeout(&addr, wait) else { return false };
    let Ok(port) = probe.local_addr().map(|a| a.port()) else { return false };
    let until = std::time::Instant::now() + wait;
    loop {
        if seen.lock().unwrap_or_else(|e| e.into_inner()).contains(&port) {
            return true;
        }
        if std::time::Instant::now() >= until {
            return false;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_count_per_home() {
        let key = |s: &str| address_key(s.parse().unwrap());
        assert_eq!(key("2001:db8:1:2::1"), key("2001:db8:1:2:ffff::9"));
        assert_ne!(key("2001:db8:1:2::1"), key("2001:db8:1:3::1"));
        assert_eq!(key("::ffff:192.0.2.1"), "192.0.2.1");
    }

    #[test]
    fn only_the_proxys_own_entry_counts() {
        let mut h = HeaderMap::new();
        assert_eq!(forwarded_for(&h), None);
        h.insert("x-forwarded-for", "10.9.9.9, 192.0.2.7".parse().unwrap());
        assert_eq!(forwarded_for(&h), "192.0.2.7".parse().ok());
    }

    #[test]
    fn one_address_gets_so_many_connections() {
        let open = Arc::default();
        let ip: IpAddr = "192.0.2.1".parse().unwrap();
        let held: Vec<_> = (0..MAX_PER_ADDRESS).map(|_| Place::take(ip, &open).unwrap()).collect();
        assert!(Place::take(ip, &open).is_none());
        assert!(Place::take("192.0.2.2".parse().unwrap(), &open).is_some());
        drop(held);
        assert!(Place::take(ip, &open).is_some());
    }

    #[test]
    fn another_program_on_the_port_is_noticed() {
        let stranger = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        assert!(!is_ours(stranger.local_addr().unwrap(), &Seen::default()));
    }
}
