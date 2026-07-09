use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

use serde::Serialize;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);

/// Result of a single endpoint reachability probe.
#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct EndpointCheck {
    pub online: bool,
    pub latency_ms: u64,
}

/// Extract `(host, port)` from an `http(s)://host[:port][/path]` endpoint.
/// Kept dependency-free on purpose — no `url` crate needed for this shape.
fn host_and_port(endpoint: &str) -> Result<(String, u16), String> {
    let trimmed = endpoint.trim();
    let (default_port, rest) = if let Some(rest) = trimmed.strip_prefix("https://") {
        (443u16, rest)
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        (80u16, rest)
    } else {
        (443u16, trimmed)
    };

    let authority = rest
        .split(['/', '?', '#'])
        .next()
        .unwrap_or_default()
        .trim();
    if authority.is_empty() {
        return Err(format!("endpoint has no host: {endpoint}"));
    }

    match authority.rsplit_once(':') {
        Some((host, port)) if !host.is_empty() => {
            let port: u16 = port
                .parse()
                .map_err(|_| format!("invalid port in endpoint: {endpoint}"))?;
            Ok((host.to_string(), port))
        }
        _ => Ok((authority.to_string(), default_port)),
    }
}

/// Measure TCP connect latency to a resolved address.
fn connect_latency(addr: &SocketAddr) -> Option<u64> {
    let start = Instant::now();
    TcpStream::connect_timeout(addr, CONNECT_TIMEOUT)
        .ok()
        .map(|_| start.elapsed().as_millis() as u64)
}

/// Probe an endpoint from the native layer (immune to webview CORS).
/// Resolves DNS, then measures a plain TCP handshake to the service port —
/// a lightweight "ping" that works against any HTTP(S) origin.
#[tauri::command]
async fn check_endpoint(endpoint: String) -> Result<EndpointCheck, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (host, port) = host_and_port(&endpoint)?;

        let addrs = (host.as_str(), port)
            .to_socket_addrs()
            .map_err(|e| format!("dns resolution failed for {host}: {e}"))?;

        for addr in addrs {
            if let Some(latency_ms) = connect_latency(&addr) {
                return Ok(EndpointCheck {
                    online: true,
                    latency_ms,
                });
            }
        }

        Ok(EndpointCheck {
            online: false,
            latency_ms: 0,
        })
    })
    .await
    .map_err(|e| format!("probe task failed: {e}"))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![check_endpoint])
        .run(tauri::generate_context!())
        .expect("error while running The Forge");
}

#[cfg(test)]
mod tests {
    use super::host_and_port;

    #[test]
    fn parses_https_default_port() {
        assert_eq!(
            host_and_port("https://api.forgeworks.dev").unwrap(),
            ("api.forgeworks.dev".into(), 443)
        );
    }

    #[test]
    fn parses_http_with_path() {
        assert_eq!(
            host_and_port("http://portal.example.com/health?x=1").unwrap(),
            ("portal.example.com".into(), 80)
        );
    }

    #[test]
    fn parses_explicit_port() {
        assert_eq!(
            host_and_port("https://relay.example.com:8443/ws").unwrap(),
            ("relay.example.com".into(), 8443)
        );
    }

    #[test]
    fn parses_bare_host() {
        assert_eq!(
            host_and_port("example.com").unwrap(),
            ("example.com".into(), 443)
        );
    }

    #[test]
    fn rejects_empty_host() {
        assert!(host_and_port("https://").is_err());
        assert!(host_and_port("   ").is_err());
    }
}
