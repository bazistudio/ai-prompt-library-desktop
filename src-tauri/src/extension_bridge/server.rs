use std::io::Read;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;
use tiny_http::{Header, Response, Server};

use super::auth::AuthManager;
use super::routes::{handle_capture_post, handle_request, RequestContext};
use super::state::{
    CaptureBroker, ExtensionBridgeConfig, ExtensionBridgeStatus, ExtensionCaptureEvent,
    SharedSnapshot, DEFAULT_BRIDGE_PORT, LOOPBACK_HOST, MAX_CAPTURE_BODY_BYTES,
};

pub type CaptureEmitter = Arc<dyn Fn(ExtensionCaptureEvent) -> Result<(), String> + Send + Sync>;

struct RunningServer {
    server: Arc<Server>,
    worker: Option<JoinHandle<()>>,
    bound_port: u16,
}

/// Manages the lifecycle of the local-only (`127.0.0.1`) HTTP bridge server.
pub struct BridgeServerController {
    snapshot: SharedSnapshot,
    auth: Arc<AuthManager>,
    capture_broker: Arc<CaptureBroker>,
    capture_emitter: CaptureEmitter,
    config: Mutex<ExtensionBridgeConfig>,
    running: Arc<AtomicBool>,
    runtime: Mutex<Option<RunningServer>>,
    last_error: Mutex<Option<String>>,
}

impl BridgeServerController {
    #[cfg(test)]
    pub fn new(snapshot: SharedSnapshot, auth: Arc<AuthManager>) -> Self {
        Self::with_capture(
            snapshot,
            auth,
            Arc::new(CaptureBroker::new()),
            Arc::new(|_| Err("Desktop WebView handle unavailable.".to_string())),
        )
    }

    pub fn with_capture(
        snapshot: SharedSnapshot,
        auth: Arc<AuthManager>,
        capture_broker: Arc<CaptureBroker>,
        capture_emitter: CaptureEmitter,
    ) -> Self {
        Self {
            snapshot,
            auth,
            capture_broker,
            capture_emitter,
            config: Mutex::new(ExtensionBridgeConfig::default()),
            running: Arc::new(AtomicBool::new(false)),
            runtime: Mutex::new(None),
            last_error: Mutex::new(None),
        }
    }

    /// Starts the HTTP bridge strictly on `127.0.0.1:<port>`.
    /// Prevents duplicate server instances and reports port conflicts safely without panicking.
    pub fn start(&self, port_override: Option<u16>) -> Result<ExtensionBridgeStatus, String> {
        let mut runtime_guard = self
            .runtime
            .lock()
            .map_err(|_| "Bridge runtime lock poisoned".to_string())?;

        if runtime_guard.is_some() && self.running.load(Ordering::SeqCst) {
            drop(runtime_guard);
            return Ok(self.status());
        }

        let target_port = match port_override {
            Some(p) => p,
            None => self
                .config
                .lock()
                .map(|c| c.port)
                .unwrap_or(DEFAULT_BRIDGE_PORT),
        };

        let bind_addr = format!("{}:{}", LOOPBACK_HOST, target_port);
        let server = match Server::http(&bind_addr) {
            Ok(srv) => Arc::new(srv),
            Err(err) => {
                let msg = format!("Failed to bind extension bridge on {}: {}", bind_addr, err);
                if let Ok(mut err_guard) = self.last_error.lock() {
                    *err_guard = Some(msg.clone());
                }
                return Err(msg);
            }
        };

        let actual_port = server
            .server_addr()
            .to_ip()
            .map(|addr| addr.port())
            .unwrap_or(target_port);

        let prev_cfg = self.config.lock().map(|c| c.clone()).unwrap_or_default();

        if let Ok(mut cfg) = self.config.lock() {
            cfg.enabled = true;
            cfg.host = LOOPBACK_HOST.to_string();
            cfg.port = actual_port;
        }
        if let Ok(mut err_guard) = self.last_error.lock() {
            *err_guard = None;
        }

        self.running.store(true, Ordering::SeqCst);

        let worker_server = Arc::clone(&server);
        let worker_running = Arc::clone(&self.running);
        let worker_snapshot = Arc::clone(&self.snapshot);
        let worker_auth = Arc::clone(&self.auth);
        let worker_broker = Arc::clone(&self.capture_broker);
        let worker_emitter = Arc::clone(&self.capture_emitter);

        let worker = thread::Builder::new()
            .name("extension-bridge-http".to_string())
            .spawn(move || {
                for mut request in worker_server.incoming_requests() {
                    if !worker_running.load(Ordering::SeqCst) {
                        break;
                    }

                    let mut host_headers = Vec::new();
                    let mut origin_headers = Vec::new();
                    let mut auth_headers = Vec::new();
                    let mut content_type_header: Option<String> = None;

                    for header in request.headers() {
                        if header.field.equiv("Host") {
                            host_headers.push(header.value.as_str().to_string());
                        } else if header.field.equiv("Origin") {
                            origin_headers.push(header.value.as_str().to_string());
                        } else if header.field.equiv("Authorization") {
                            auth_headers.push(header.value.as_str().to_string());
                        } else if header.field.equiv("Content-Type") {
                            content_type_header = Some(header.value.as_str().to_string());
                        }
                    }

                    let method_str = request.method().as_str().to_string();
                    let url_str = request.url().to_string();
                    let is_prompts_route = url_str.split('?').next() == Some("/api/v1/prompts");

                    let ctx = RequestContext {
                        method: &method_str,
                        raw_url: &url_str,
                        host_headers,
                        origin_headers,
                        auth_headers,
                        bound_port: actual_port,
                    };

                    let route_res = if method_str == "POST" {
                        let mut buf = Vec::new();
                        let _ = request
                            .as_reader()
                            .take((MAX_CAPTURE_BODY_BYTES + 1) as u64)
                            .read_to_end(&mut buf);
                        let body_too_large = buf.len() > MAX_CAPTURE_BODY_BYTES;
                        let body_str = if body_too_large {
                            String::new()
                        } else {
                            String::from_utf8_lossy(&buf).into_owned()
                        };
                        let emitter = Arc::clone(&worker_emitter);
                        handle_capture_post(
                            &ctx,
                            content_type_header.as_deref(),
                            &body_str,
                            body_too_large,
                            &worker_snapshot,
                            &worker_auth,
                            &worker_broker,
                            move |ev| emitter(ev),
                            Duration::from_secs(5),
                        )
                    } else {
                        handle_request(&ctx, &worker_snapshot, &worker_auth, true)
                    };

                    let mut response = Response::from_string(route_res.body)
                        .with_status_code(route_res.status_code);

                    if let Ok(ct_header) =
                        Header::from_bytes(&b"Content-Type"[..], route_res.content_type.as_bytes())
                    {
                        response.add_header(ct_header);
                    }
                    if let Some(allow_val) = route_res.allow_header {
                        if let Ok(allow_header) =
                            Header::from_bytes(&b"Allow"[..], allow_val.as_bytes())
                        {
                            response.add_header(allow_header);
                        }
                    }
                    if let Some(ref origin) = route_res.cors_allow_origin {
                        if let Ok(h) = Header::from_bytes(
                            &b"Access-Control-Allow-Origin"[..],
                            origin.as_bytes(),
                        ) {
                            response.add_header(h);
                        }
                        let allow_headers: &[u8] = if is_prompts_route {
                            &b"Authorization, Content-Type"[..]
                        } else {
                            &b"Authorization"[..]
                        };
                        if let Ok(h) =
                            Header::from_bytes(&b"Access-Control-Allow-Headers"[..], allow_headers)
                        {
                            response.add_header(h);
                        }
                        let allow_methods: &[u8] = if is_prompts_route {
                            &b"GET, POST, OPTIONS"[..]
                        } else {
                            &b"GET, OPTIONS"[..]
                        };
                        if let Ok(h) =
                            Header::from_bytes(&b"Access-Control-Allow-Methods"[..], allow_methods)
                        {
                            response.add_header(h);
                        }
                        if let Ok(h) = Header::from_bytes(&b"Vary"[..], &b"Origin"[..]) {
                            response.add_header(h);
                        }
                    }

                    let _ = request.respond(response);
                }
                worker_running.store(false, Ordering::SeqCst);
            })
            .map_err(|e| {
                let msg = format!("Failed to spawn extension bridge worker thread: {}", e);
                self.running.store(false, Ordering::SeqCst);
                if let Ok(mut cfg) = self.config.lock() {
                    *cfg = prev_cfg;
                }
                if let Ok(mut err_guard) = self.last_error.lock() {
                    *err_guard = Some(msg.clone());
                }
                msg
            })?;

        *runtime_guard = Some(RunningServer {
            server,
            worker: Some(worker),
            bound_port: actual_port,
        });

        drop(runtime_guard);
        Ok(self.status())
    }

    /// Gracefully stops the HTTP bridge and releases listener and worker thread resources.
    pub fn stop(&self) -> Result<ExtensionBridgeStatus, String> {
        self.running.store(false, Ordering::SeqCst);

        let mut runtime_guard = self
            .runtime
            .lock()
            .map_err(|_| "Bridge runtime lock poisoned".to_string())?;

        if let Some(mut running_srv) = runtime_guard.take() {
            running_srv.server.unblock();
            if let Some(handle) = running_srv.worker.take() {
                let _ = handle.join();
            }
        }

        if let Ok(mut cfg) = self.config.lock() {
            cfg.enabled = false;
        }

        drop(runtime_guard);
        Ok(self.status())
    }

    /// Returns non-sensitive bridge lifecycle and snapshot metadata.
    pub fn status(&self) -> ExtensionBridgeStatus {
        let cfg = self.config.lock().map(|c| c.clone()).unwrap_or_default();

        let bound_port = self
            .runtime
            .lock()
            .ok()
            .and_then(|r| r.as_ref().map(|srv| srv.bound_port))
            .unwrap_or(cfg.port);

        let (is_locked, snapshot_version, last_synced_at, prompt_count) = match self.snapshot.read()
        {
            Ok(guard) => (
                guard.is_locked,
                guard.snapshot_version,
                guard.synced_at,
                guard.prompts.len(),
            ),
            Err(_) => (true, 0, None, 0),
        };

        let last_error = self.last_error.lock().ok().and_then(|e| e.clone());

        ExtensionBridgeStatus {
            running: self.running.load(Ordering::SeqCst),
            enabled: cfg.enabled,
            host: LOOPBACK_HOST.to_string(),
            port: bound_port,
            is_locked,
            snapshot_version,
            last_synced_at,
            prompt_count,
            last_error,
        }
    }
}

impl Drop for BridgeServerController {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}
