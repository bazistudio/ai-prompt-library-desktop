pub mod auth;
pub mod origin_store;
pub mod routes;
pub mod server;
pub mod state;

use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

use auth::{AuthManager, ExtensionPairingStatus, PairingBootstrapResponse, WindowsCredentialStore};
use origin_store::{
    FileOriginConfigStore, OriginConfigStore, OriginEnvironment, UnavailableOriginConfigStore,
};
use server::{BridgeServerController, CaptureEmitter};
use state::{
    new_shared_snapshot, CaptureAck, CaptureBroker, ExtensionBridgeStatus,
    ExtensionSnapshotPayload, SharedSnapshot,
};

/// Tauri-managed wrapper for the local Chrome Extension bridge.
pub struct ExtensionBridgeManager {
    snapshot: SharedSnapshot,
    controller: BridgeServerController,
    auth: Arc<AuthManager>,
    capture_broker: Arc<CaptureBroker>,
}

impl ExtensionBridgeManager {
    pub fn with_config_dir(config_dir: Option<PathBuf>) -> Self {
        Self::with_app_handle(config_dir, None)
    }

    pub fn with_app_handle(config_dir: Option<PathBuf>, app_handle: Option<AppHandle>) -> Self {
        let snapshot = new_shared_snapshot();
        let store = Arc::new(WindowsCredentialStore::new());
        let origin_store: Arc<dyn OriginConfigStore> = match config_dir {
            Some(dir) => Arc::new(FileOriginConfigStore::new(dir)),
            None => Arc::new(UnavailableOriginConfigStore),
        };
        let auth = Arc::new(AuthManager::new(store, origin_store));
        let capture_broker = Arc::new(CaptureBroker::new());
        let emitter: CaptureEmitter = match app_handle {
            Some(handle) => Arc::new(move |ev| {
                handle
                    .emit("prompty:extension-capture", ev)
                    .map_err(|e| e.to_string())
            }),
            None => Arc::new(|_| Err("Desktop WebView handle unavailable.".to_string())),
        };
        Self {
            snapshot: Arc::clone(&snapshot),
            controller: BridgeServerController::with_capture(
                snapshot,
                Arc::clone(&auth),
                Arc::clone(&capture_broker),
                emitter,
            ),
            auth,
            capture_broker,
        }
    }

    pub fn ack_capture(&self, ack: CaptureAck) -> Result<(), String> {
        self.capture_broker.complete_ack(ack)
    }

    pub fn start(&self, port: Option<u16>) -> Result<ExtensionBridgeStatus, String> {
        self.controller.start(port)
    }

    pub fn stop(&self) -> Result<ExtensionBridgeStatus, String> {
        self.controller.stop()
    }

    pub fn status(&self) -> ExtensionBridgeStatus {
        self.controller.status()
    }

    pub fn pairing_status(&self) -> ExtensionPairingStatus {
        self.auth.pairing_status()
    }

    pub fn initialize_pairing(&self) -> Result<PairingBootstrapResponse, String> {
        self.auth.initialize_pairing()
    }

    pub fn rotate_pairing_token(&self) -> Result<PairingBootstrapResponse, String> {
        self.auth.rotate_token()
    }

    pub fn revoke_pairing_token(&self) -> Result<ExtensionPairingStatus, String> {
        self.auth.revoke_token()
    }

    pub fn set_allowed_origins(
        &self,
        origins: Vec<String>,
    ) -> Result<ExtensionPairingStatus, String> {
        self.auth.set_allowed_origins(origins)
    }

    pub fn register_origin(
        &self,
        origin: String,
        environment: OriginEnvironment,
    ) -> Result<ExtensionPairingStatus, String> {
        self.auth.register_origin(origin, environment)
    }

    pub fn remove_origin(&self, origin: String) -> Result<ExtensionPairingStatus, String> {
        self.auth.remove_origin(&origin)
    }

    /// Validates payload before acquiring write lock, then atomically replaces the in-memory snapshot.
    /// Rejects updates while desktop is locked; never accepts frontend lock-bypass authority.
    pub fn sync_snapshot(
        &self,
        payload: ExtensionSnapshotPayload,
    ) -> Result<ExtensionBridgeStatus, String> {
        payload.validate()?;
        let mut guard = self
            .snapshot
            .write()
            .map_err(|_| "Snapshot lock poisoned".to_string())?;
        guard.apply_sanitized_payload(payload)?;
        drop(guard);
        Ok(self.status())
    }

    /// Immediate trusted Rust lock: sets locked=true, clears all collections, invalidates sync state.
    pub fn lock(&self) -> Result<ExtensionBridgeStatus, String> {
        let mut guard = self
            .snapshot
            .write()
            .map_err(|_| "Snapshot lock poisoned".to_string())?;
        guard.lock_and_clear()?;
        drop(guard);
        Ok(self.status())
    }

    /// Trusted Rust unlock: clears locked flag but keeps snapshot unavailable (503) until fresh sync.
    pub fn unlock(&self) -> Result<ExtensionBridgeStatus, String> {
        let mut guard = self
            .snapshot
            .write()
            .map_err(|_| "Snapshot lock poisoned".to_string())?;
        guard.unlock();
        drop(guard);
        Ok(self.status())
    }
}

impl Default for ExtensionBridgeManager {
    fn default() -> Self {
        Self::with_config_dir(None)
    }
}

#[tauri::command]
pub fn get_extension_bridge_status(
    bridge: State<'_, ExtensionBridgeManager>,
) -> ExtensionBridgeStatus {
    bridge.status()
}

#[tauri::command]
pub fn start_extension_bridge(
    bridge: State<'_, ExtensionBridgeManager>,
) -> Result<ExtensionBridgeStatus, String> {
    bridge.start(None)
}

#[tauri::command]
pub fn stop_extension_bridge(
    bridge: State<'_, ExtensionBridgeManager>,
) -> Result<ExtensionBridgeStatus, String> {
    bridge.stop()
}

#[tauri::command]
pub fn get_extension_pairing_status(
    bridge: State<'_, ExtensionBridgeManager>,
) -> ExtensionPairingStatus {
    bridge.pairing_status()
}

#[tauri::command]
pub fn initialize_extension_pairing(
    bridge: State<'_, ExtensionBridgeManager>,
) -> Result<PairingBootstrapResponse, String> {
    bridge.initialize_pairing()
}

#[tauri::command]
pub fn rotate_extension_pairing_token(
    bridge: State<'_, ExtensionBridgeManager>,
) -> Result<PairingBootstrapResponse, String> {
    bridge.rotate_pairing_token()
}

#[tauri::command]
pub fn revoke_extension_pairing_token(
    bridge: State<'_, ExtensionBridgeManager>,
) -> Result<ExtensionPairingStatus, String> {
    bridge.revoke_pairing_token()
}

#[tauri::command]
pub fn set_extension_allowed_origins(
    bridge: State<'_, ExtensionBridgeManager>,
    origins: Vec<String>,
) -> Result<ExtensionPairingStatus, String> {
    bridge.set_allowed_origins(origins)
}

#[tauri::command]
pub fn register_extension_origin(
    bridge: State<'_, ExtensionBridgeManager>,
    origin: String,
    environment: OriginEnvironment,
) -> Result<ExtensionPairingStatus, String> {
    bridge.register_origin(origin, environment)
}

#[tauri::command]
pub fn remove_extension_origin(
    bridge: State<'_, ExtensionBridgeManager>,
    origin: String,
) -> Result<ExtensionPairingStatus, String> {
    bridge.remove_origin(origin)
}

#[tauri::command]
pub fn sync_extension_snapshot(
    bridge: State<'_, ExtensionBridgeManager>,
    payload: ExtensionSnapshotPayload,
) -> Result<ExtensionBridgeStatus, String> {
    bridge.sync_snapshot(payload)
}

#[tauri::command]
pub fn ack_extension_capture(
    bridge: State<'_, ExtensionBridgeManager>,
    ack: CaptureAck,
) -> Result<(), String> {
    bridge.ack_capture(ack)
}

#[tauri::command]
pub fn lock_extension_bridge(
    bridge: State<'_, ExtensionBridgeManager>,
) -> Result<ExtensionBridgeStatus, String> {
    bridge.lock()
}

#[tauri::command]
pub fn unlock_extension_bridge(
    bridge: State<'_, ExtensionBridgeManager>,
) -> Result<ExtensionBridgeStatus, String> {
    bridge.unlock()
}

#[cfg(test)]
mod tests {
    use super::auth::{
        constant_time_token_eq, generate_pairing_token, validate_host, validate_origin,
        AuthManager, CredentialStore, TOKEN_HEX_LEN,
    };
    use super::origin_store::{
        FileOriginConfigStore, OriginConfigStore, OriginEnvironment, PersistedOriginConfig,
        MAX_ORIGIN_CONFIG_BYTES, MAX_TOTAL_ORIGINS,
    };
    use super::routes::{handle_request, RequestContext};
    use super::server::BridgeServerController;
    use super::state::{
        new_shared_snapshot, ExtensionBridgeConfig, ExtensionCategory, ExtensionProject,
        ExtensionPrompt, ExtensionSnapshot, ExtensionSnapshotPayload, ExtensionSubcategory,
        DEFAULT_BRIDGE_PORT, LOOPBACK_HOST,
    };
    use std::collections::HashSet;
    use std::io::{Read, Write};
    use std::net::TcpStream;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    struct InMemoryCredentialStore {
        secret: Mutex<Option<String>>,
    }

    impl InMemoryCredentialStore {
        fn new() -> Self {
            Self {
                secret: Mutex::new(None),
            }
        }
    }

    impl CredentialStore for InMemoryCredentialStore {
        fn load_secret(&self) -> Result<Option<String>, String> {
            Ok(self.secret.lock().unwrap().clone())
        }

        fn save_secret(&self, secret: &str) -> Result<(), String> {
            *self.secret.lock().unwrap() = Some(secret.to_string());
            Ok(())
        }

        fn delete_secret(&self) -> Result<(), String> {
            *self.secret.lock().unwrap() = None;
            Ok(())
        }
    }

    struct InMemoryOriginConfigStore {
        config: Mutex<Option<PersistedOriginConfig>>,
    }

    impl InMemoryOriginConfigStore {
        fn new() -> Self {
            Self {
                config: Mutex::new(None),
            }
        }
    }

    impl OriginConfigStore for InMemoryOriginConfigStore {
        fn load_config(&self) -> Result<Option<PersistedOriginConfig>, String> {
            Ok(self.config.lock().unwrap().clone())
        }

        fn save_config(&self, config: &PersistedOriginConfig) -> Result<(), String> {
            config.validate()?;
            *self.config.lock().unwrap() = Some(config.clone());
            Ok(())
        }
    }

    struct FailingOriginConfigStore;

    impl OriginConfigStore for FailingOriginConfigStore {
        fn load_config(&self) -> Result<Option<PersistedOriginConfig>, String> {
            Err("Simulated origin store read failure".to_string())
        }

        fn save_config(&self, _config: &PersistedOriginConfig) -> Result<(), String> {
            Err("Simulated origin store write failure".to_string())
        }
    }

    fn new_test_auth() -> AuthManager {
        AuthManager::new(
            Arc::new(InMemoryCredentialStore::new()),
            Arc::new(InMemoryOriginConfigStore::new()),
        )
    }

    struct FailingCredentialStore;

    impl CredentialStore for FailingCredentialStore {
        fn load_secret(&self) -> Result<Option<String>, String> {
            Err("Simulated OS credential store failure".to_string())
        }

        fn save_secret(&self, _secret: &str) -> Result<(), String> {
            Err("Simulated OS credential store write failure".to_string())
        }

        fn delete_secret(&self) -> Result<(), String> {
            Err("Simulated OS credential store delete failure".to_string())
        }
    }

    fn make_ctx<'a>(
        method: &'a str,
        raw_url: &'a str,
        port: u16,
        auth_header: Option<&str>,
        origin: Option<&str>,
    ) -> RequestContext<'a> {
        RequestContext {
            method,
            raw_url,
            host_headers: vec![format!("127.0.0.1:{}", port)],
            origin_headers: origin.map(|o| vec![o.to_string()]).unwrap_or_default(),
            auth_headers: auth_header.map(|a| vec![a.to_string()]).unwrap_or_default(),
            bound_port: port,
        }
    }

    fn sample_prompt() -> ExtensionPrompt {
        ExtensionPrompt {
            id: "prompt-secret-1".to_string(),
            title: "Confidential System Prompt".to_string(),
            description: Some("Private description".to_string()),
            category: "Coding".to_string(),
            category_id: Some("cat_coding".to_string()),
            subcategory_id: None,
            subcategory_name: None,
            project_id: Some("proj_default".to_string()),
            project_name: Some("General Workspace".to_string()),
            project_color: Some("#6366f1".to_string()),
            is_favorite: true,
            is_archived: false,
            current_version: 1,
            created_at: 1700000000000,
            updated_at: 1700000001000,
            current_content: Some("TOP_SECRET_PROMPT_BODY".to_string()),
            tags: vec!["internal".to_string()],
            text_direction: Some("ltr".to_string()),
            language: Some("en".to_string()),
            versions: None,
        }
    }

    #[test]
    fn test_secure_token_generation_and_entropy() {
        let t1 = generate_pairing_token().expect("CSPRNG token generation must succeed");
        let t2 = generate_pairing_token().expect("CSPRNG token generation must succeed");
        assert_eq!(t1.len(), TOKEN_HEX_LEN);
        assert_eq!(t2.len(), TOKEN_HEX_LEN);
        assert!(t1.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(t1, t2, "Two CSPRNG 256-bit tokens must not collide");
    }

    #[test]
    fn test_constant_time_token_comparison() {
        let token = generate_pairing_token().unwrap();
        assert!(constant_time_token_eq(&token, &token));
        let mut wrong = token.clone();
        wrong.replace_range(0..1, if token.starts_with('a') { "b" } else { "a" });
        assert!(!constant_time_token_eq(&wrong, &token));
        assert!(!constant_time_token_eq("short", &token));
        assert!(!constant_time_token_eq("", &token));
    }

    #[test]
    fn test_bearer_auth_initialization_rotation_and_revocation() {
        let auth = new_test_auth();
        assert!(!auth.pairing_status().paired);

        // First initialization succeeds
        let init = auth.initialize_pairing().unwrap();
        assert!(init.status.paired);
        assert!(auth
            .authenticate_request(&[format!("Bearer {}", init.token)])
            .is_ok());

        // Second initialization MUST fail safely and preserve the existing token
        let reinit = auth.initialize_pairing();
        assert!(reinit.is_err());
        assert!(auth
            .authenticate_request(&[format!("Bearer {}", init.token)])
            .is_ok());

        // Explicit rotation invalidates old token immediately and activates the new one
        let rotated = auth.rotate_token().unwrap();
        assert_ne!(rotated.token, init.token);
        assert!(auth
            .authenticate_request(&[format!("Bearer {}", init.token)])
            .is_err());
        assert!(auth
            .authenticate_request(&[format!("Bearer {}", rotated.token)])
            .is_ok());

        // Revoke invalidates active token immediately
        let revoked_status = auth.revoke_token().unwrap();
        assert!(!revoked_status.paired);
        assert!(auth
            .authenticate_request(&[format!("Bearer {}", rotated.token)])
            .is_err());
    }

    #[test]
    fn test_missing_malformed_and_duplicate_auth_headers() {
        let auth = new_test_auth();
        let init = auth.initialize_pairing().unwrap();

        assert!(auth.authenticate_request(&[]).is_err());
        assert!(auth
            .authenticate_request(&["Basic dXNlcjpwYXNz".to_string()])
            .is_err());
        assert!(auth.authenticate_request(&["Bearer ".to_string()]).is_err());
        assert!(auth
            .authenticate_request(&[
                format!("Bearer {}", init.token),
                format!("Bearer {}", init.token),
            ])
            .is_err());
    }

    #[test]
    fn test_host_header_validation() {
        assert!(validate_host(&["127.0.0.1:47821".to_string()], 47821).is_ok());
        assert!(validate_host(&["localhost:47821".to_string()], 47821).is_ok());
        assert!(validate_host(&["LOCALHOST:47821".to_string()], 47821).is_ok());
        // Reject missing, duplicate, wrong port, or external host
        assert!(validate_host(&[], 47821).is_err());
        assert!(validate_host(
            &["127.0.0.1:47821".to_string(), "127.0.0.1:47821".to_string()],
            47821
        )
        .is_err());
        assert!(validate_host(&["127.0.0.1:9999".to_string()], 47821).is_err());
        assert!(validate_host(&["evil.example:47821".to_string()], 47821).is_err());
        assert!(validate_host(&["0.0.0.0:47821".to_string()], 47821).is_err());
    }

    #[test]
    fn test_origin_and_paired_extension_identity_validation() {
        let mut allowed = HashSet::new();
        allowed.insert("chrome-extension://abcdefghijklmnopabcdefghijklmnop".to_string());

        assert_eq!(validate_origin(&[], &allowed).unwrap(), None);
        assert_eq!(
            validate_origin(
                &["chrome-extension://abcdefghijklmnopabcdefghijklmnop".to_string()],
                &allowed
            )
            .unwrap(),
            Some("chrome-extension://abcdefghijklmnopabcdefghijklmnop".to_string())
        );

        // Reject unpaired extension, blanket wildcard, null, web origin, duplicate
        assert!(validate_origin(
            &["chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz".to_string()],
            &allowed
        )
        .is_err());
        assert!(validate_origin(&["chrome-extension://*".to_string()], &allowed).is_err());
        assert!(validate_origin(&["null".to_string()], &allowed).is_err());
        assert!(validate_origin(&["https://evil.example".to_string()], &allowed).is_err());
        assert!(validate_origin(
            &[
                "chrome-extension://abcdefghijklmnopabcdefghijklmnop".to_string(),
                "chrome-extension://abcdefghijklmnopabcdefghijklmnop".to_string()
            ],
            &allowed
        )
        .is_err());
    }

    #[test]
    fn test_lock_state_enforcement_and_no_unauthenticated_lock_disclosure() {
        let shared = new_shared_snapshot();
        {
            let mut guard = shared.write().unwrap();
            guard.apply_update(vec![], vec![], vec![], vec![], false, 1000);
        }
        {
            let mut guard = shared.write().unwrap();
            guard.apply_update(vec![sample_prompt()], vec![], vec![], vec![], true, 123456);
        }
        let auth = new_test_auth();
        let init = auth.initialize_pairing().unwrap();

        // Unauthenticated health must NOT disclose lock state or prompt data
        let health_ctx = make_ctx("GET", "/api/v1/health", 47821, None, None);
        let health_res = handle_request(&health_ctx, &shared, &auth, true);
        assert_eq!(health_res.status_code, 200);
        assert!(!health_res.body.contains("\"locked\""));
        assert!(!health_res.body.contains("TOP_SECRET_PROMPT_BODY"));

        // Unauthenticated protected route must return 401 (never 423)
        let unauth_ctx = make_ctx("GET", "/api/v1/prompts", 47821, None, None);
        let unauth_res = handle_request(&unauth_ctx, &shared, &auth, true);
        assert_eq!(unauth_res.status_code, 401);

        // Authenticated protected route while locked must return 423 Locked
        let auth_header = format!("Bearer {}", init.token);
        let locked_ctx = make_ctx("GET", "/api/v1/prompts", 47821, Some(&auth_header), None);
        let locked_res = handle_request(&locked_ctx, &shared, &auth, true);
        assert_eq!(locked_res.status_code, 423);
        assert!(locked_res.body.contains("\"DESKTOP_LOCKED\""));

        // Unlock -> returns 200 OK with authenticated prompt list
        shared.write().unwrap().is_locked = false;
        let unlocked_res = handle_request(&locked_ctx, &shared, &auth, true);
        assert_eq!(unlocked_res.status_code, 200);
        assert!(unlocked_res.body.contains("TOP_SECRET_PROMPT_BODY"));
    }

    #[test]
    fn test_credential_store_failure_fails_closed() {
        let auth = AuthManager::new(
            Arc::new(FailingCredentialStore),
            Arc::new(InMemoryOriginConfigStore::new()),
        );
        let status = auth.pairing_status();
        assert!(!status.paired);
        assert!(!status.credential_store_available);
        assert!(auth.initialize_pairing().is_err());
        assert!(auth.rotate_token().is_err());
        assert!(!auth.pairing_status().paired);
    }

    #[test]
    fn test_auth_failure_rate_limiting_and_host_origin_isolation() {
        let store = Arc::new(InMemoryCredentialStore::new());
        let auth = AuthManager::with_rate_limit(
            store,
            Arc::new(InMemoryOriginConfigStore::new()),
            3,
            Duration::from_secs(60),
        );
        let init = auth.initialize_pairing().unwrap();
        let paired_origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
        auth.set_allowed_origins(vec![paired_origin.to_string()])
            .unwrap();

        let shared = new_shared_snapshot();
        {
            let mut guard = shared.write().unwrap();
            guard.apply_update(vec![], vec![], vec![], vec![], false, 1000);
        }

        // 1. Repeated hostile invalid-Origin (403) requests must NOT exhaust Bearer budget
        let hostile_origin_ctx = make_ctx(
            "GET",
            "/api/v1/prompts",
            47821,
            None,
            Some("https://evil.example"),
        );
        for _ in 0..10 {
            let res = handle_request(&hostile_origin_ctx, &shared, &auth, true);
            assert_eq!(res.status_code, 403);
        }

        // 2. Repeated hostile invalid-Host (403) requests must NOT exhaust Bearer budget
        let hostile_host_ctx = RequestContext {
            method: "GET",
            raw_url: "/api/v1/prompts",
            host_headers: vec!["evil.example:47821".to_string()],
            origin_headers: vec![],
            auth_headers: vec![],
            bound_port: 47821,
        };
        for _ in 0..10 {
            let res = handle_request(&hostile_host_ctx, &shared, &auth, true);
            assert_eq!(res.status_code, 403);
        }

        // 3. Legitimate paired extension authenticates cleanly after hostile 403 floods
        let valid_header = format!("Bearer {}", init.token);
        let valid_ctx = make_ctx(
            "GET",
            "/api/v1/prompts",
            47821,
            Some(&valid_header),
            Some(paired_origin),
        );
        let valid_res = handle_request(&valid_ctx, &shared, &auth, true);
        assert_eq!(valid_res.status_code, 200);

        // 4. Invalid Bearer attempts on valid Host/Origin still trigger 401 -> 429 rate limit
        let bad_ctx = make_ctx(
            "GET",
            "/api/v1/prompts",
            47821,
            Some("Bearer wrong"),
            Some(paired_origin),
        );
        for _ in 0..3 {
            let res = handle_request(&bad_ctx, &shared, &auth, true);
            assert_eq!(res.status_code, 401);
        }
        let limited = handle_request(&bad_ctx, &shared, &auth, true);
        assert_eq!(limited.status_code, 429);
        assert!(limited.body.contains("\"RATE_LIMITED\""));

        // 5. Valid Bearer token is still accepted even after unauthenticated 401 flood
        let valid_after_flood = handle_request(&valid_ctx, &shared, &auth, true);
        assert_eq!(valid_after_flood.status_code, 200);
    }

    #[test]
    fn test_prompts_filtering_sorting_pagination_and_validation() {
        let shared = new_shared_snapshot();
        {
            let mut guard = shared.write().unwrap();
            guard.apply_update(vec![], vec![], vec![], vec![], false, 1000);
        }
        let mut p1 = sample_prompt();
        p1.id = "p_b".to_string();
        p1.title = "Rust Systems Prompt".to_string();
        p1.category_id = Some("cat_coding".to_string());
        p1.project_id = Some("proj_1".to_string());
        p1.is_favorite = true;
        p1.updated_at = 2000;

        let mut p2 = sample_prompt();
        p2.id = "p_a".to_string();
        p2.title = "Rust Testing Prompt".to_string();
        p2.category_id = Some("cat_coding".to_string());
        p2.project_id = Some("proj_1".to_string());
        p2.is_favorite = false;
        p2.updated_at = 2000; // same updated_at as p_b -> p_a must sort before p_b (id ASC)

        let mut p3 = sample_prompt();
        p3.id = "p_c".to_string();
        p3.title = "Marketing Copy".to_string();
        p3.category = "Marketing".to_string();
        p3.category_id = Some("cat_marketing".to_string());
        p3.project_id = Some("proj_2".to_string());
        p3.is_favorite = true;
        p3.updated_at = 3000; // newest -> sorts first

        {
            let mut guard = shared.write().unwrap();
            guard.apply_update(vec![p1, p2, p3], vec![], vec![], vec![], false, 5000);
        }

        let auth = new_test_auth();
        let init = auth.initialize_pairing().unwrap();
        let bearer = format!("Bearer {}", init.token);

        // Default limit = 50, deterministic order: p_c (3000), p_a (2000), p_b (2000)
        let res = handle_request(
            &make_ctx("GET", "/api/v1/prompts", 47821, Some(&bearer), None),
            &shared,
            &auth,
            true,
        );
        assert_eq!(res.status_code, 200);
        let parsed: serde_json::Value = serde_json::from_str(&res.body).unwrap();
        assert_eq!(parsed["pagination"]["limit"], 50);
        assert_eq!(parsed["pagination"]["offset"], 0);
        assert_eq!(parsed["pagination"]["total"], 3);
        assert_eq!(parsed["pagination"]["hasMore"], false);
        assert_eq!(parsed["items"][0]["id"], "p_c");
        assert_eq!(parsed["items"][1]["id"], "p_a");
        assert_eq!(parsed["items"][2]["id"], "p_b");

        // Max limit 200 accepted
        let res_200 = handle_request(
            &make_ctx(
                "GET",
                "/api/v1/prompts?limit=200&offset=0",
                47821,
                Some(&bearer),
                None,
            ),
            &shared,
            &auth,
            true,
        );
        assert_eq!(res_200.status_code, 200);

        // Pagination slice: limit=1&offset=1 -> returns p_a, hasMore=true
        let page = handle_request(
            &make_ctx(
                "GET",
                "/api/v1/prompts?limit=1&offset=1",
                47821,
                Some(&bearer),
                None,
            ),
            &shared,
            &auth,
            true,
        );
        assert_eq!(page.status_code, 200);
        let page_json: serde_json::Value = serde_json::from_str(&page.body).unwrap();
        assert_eq!(page_json["items"].as_array().unwrap().len(), 1);
        assert_eq!(page_json["items"][0]["id"], "p_a");
        assert_eq!(page_json["pagination"]["hasMore"], true);

        // Combined filters: search=rust&categoryId=cat_coding&projectId=proj_1&favorite=true -> p_b
        let filtered = handle_request(
            &make_ctx(
                "GET",
                "/api/v1/prompts?search=rust&categoryId=cat_coding&projectId=proj_1&favorite=true",
                47821,
                Some(&bearer),
                None,
            ),
            &shared,
            &auth,
            true,
        );
        assert_eq!(filtered.status_code, 200);
        let f_json: serde_json::Value = serde_json::from_str(&filtered.body).unwrap();
        assert_eq!(f_json["pagination"]["total"], 1);
        assert_eq!(f_json["items"][0]["id"], "p_b");

        // Empty result pagination
        let empty = handle_request(
            &make_ctx(
                "GET",
                "/api/v1/prompts?search=nonexistent_xyz",
                47821,
                Some(&bearer),
                None,
            ),
            &shared,
            &auth,
            true,
        );
        assert_eq!(empty.status_code, 200);
        let e_json: serde_json::Value = serde_json::from_str(&empty.body).unwrap();
        assert_eq!(e_json["pagination"]["total"], 0);
        assert_eq!(e_json["items"].as_array().unwrap().len(), 0);
        assert_eq!(e_json["pagination"]["hasMore"], false);

        // Invalid / duplicate / unknown query parameters return 400
        let invalid_urls = [
            "/api/v1/prompts?limit=201",
            "/api/v1/prompts?limit=0",
            "/api/v1/prompts?offset=-1",
            "/api/v1/prompts?favorite=yes",
            "/api/v1/prompts?limit=10&limit=20",
            "/api/v1/prompts?unknownParam=1",
        ];
        for url in invalid_urls {
            let bad = handle_request(
                &make_ctx("GET", url, 47821, Some(&bearer), None),
                &shared,
                &auth,
                true,
            );
            assert_eq!(bad.status_code, 400, "URL {} must return 400", url);
            assert!(bad.body.contains("\"INVALID_QUERY_PARAM\""));
        }
    }

    #[test]
    fn test_individual_prompt_categories_and_projects_endpoints() {
        let shared = new_shared_snapshot();
        {
            let mut guard = shared.write().unwrap();
            guard.apply_update(vec![], vec![], vec![], vec![], false, 1000);
        }
        let cat = ExtensionCategory {
            id: "cat_coding".to_string(),
            name: "Coding".to_string(),
            sort_order: 1,
            is_default: true,
            created_at: 100,
            updated_at: 100,
        };
        let sub = ExtensionSubcategory {
            id: "sub_rust".to_string(),
            category_id: "cat_coding".to_string(),
            name: "Rust".to_string(),
            sort_order: 1,
            created_at: 100,
            updated_at: 100,
        };
        let proj = ExtensionProject {
            id: "proj_default".to_string(),
            name: "General".to_string(),
            description: Some("Default".to_string()),
            color: "#6366f1".to_string(),
            icon: "folder".to_string(),
            sort_order: 1,
            is_default: true,
            prompt_count: Some(1),
            created_at: 100,
            updated_at: 100,
        };
        {
            let mut guard = shared.write().unwrap();
            guard.apply_update(
                vec![sample_prompt()],
                vec![cat],
                vec![sub],
                vec![proj],
                false,
                5000,
            );
        }

        let auth = new_test_auth();
        let init = auth.initialize_pairing().unwrap();
        let bearer = format!("Bearer {}", init.token);

        // Individual prompt: 200 existing, 404 missing, 400 malformed
        let ok_p = handle_request(
            &make_ctx(
                "GET",
                "/api/v1/prompts/prompt-secret-1",
                47821,
                Some(&bearer),
                None,
            ),
            &shared,
            &auth,
            true,
        );
        assert_eq!(ok_p.status_code, 200);
        assert!(ok_p.body.contains("\"prompt\""));
        assert!(ok_p.body.contains("prompt-secret-1"));

        let missing_p = handle_request(
            &make_ctx(
                "GET",
                "/api/v1/prompts/does-not-exist",
                47821,
                Some(&bearer),
                None,
            ),
            &shared,
            &auth,
            true,
        );
        assert_eq!(missing_p.status_code, 404);
        assert!(missing_p.body.contains("\"PROMPT_NOT_FOUND\""));

        let bad_id = handle_request(
            &make_ctx(
                "GET",
                "/api/v1/prompts/..%2Fetc",
                47821,
                Some(&bearer),
                None,
            ),
            &shared,
            &auth,
            true,
        );
        assert_eq!(bad_id.status_code, 400);

        // Categories & projects require auth (401), enforce lock (423), and exclude folder_name
        assert_eq!(
            handle_request(
                &make_ctx("GET", "/api/v1/categories", 47821, None, None),
                &shared,
                &auth,
                true
            )
            .status_code,
            401
        );
        assert_eq!(
            handle_request(
                &make_ctx("GET", "/api/v1/projects", 47821, None, None),
                &shared,
                &auth,
                true
            )
            .status_code,
            401
        );

        let cats = handle_request(
            &make_ctx("GET", "/api/v1/categories", 47821, Some(&bearer), None),
            &shared,
            &auth,
            true,
        );
        assert_eq!(cats.status_code, 200);
        assert!(cats.body.contains("cat_coding"));
        assert!(!cats.body.contains("folder_name"));

        let projs = handle_request(
            &make_ctx("GET", "/api/v1/projects", 47821, Some(&bearer), None),
            &shared,
            &auth,
            true,
        );
        assert_eq!(projs.status_code, 200);
        assert!(projs.body.contains("proj_default"));

        // Lock enforcement on categories & projects
        shared.write().unwrap().is_locked = true;
        assert_eq!(
            handle_request(
                &make_ctx("GET", "/api/v1/categories", 47821, Some(&bearer), None),
                &shared,
                &auth,
                true
            )
            .status_code,
            423
        );
        assert_eq!(
            handle_request(
                &make_ctx("GET", "/api/v1/projects", 47821, Some(&bearer), None),
                &shared,
                &auth,
                true
            )
            .status_code,
            423
        );
    }

    #[test]
    fn test_phase1d1_atomic_sync_lock_clear_unlock_and_overflow() {
        let shared = new_shared_snapshot();
        let auth = new_test_auth();
        let init = auth.initialize_pairing().unwrap();
        let bearer = format!("Bearer {}", init.token);

        // 1. Default/restart state is uninitialized -> protected route returns 503
        let uninit_res = handle_request(
            &make_ctx("GET", "/api/v1/prompts", 47821, Some(&bearer), None),
            &shared,
            &auth,
            true,
        );
        assert_eq!(uninit_res.status_code, 503);
        assert!(uninit_res.body.contains("\"SNAPSHOT_UNAVAILABLE\""));

        // 2. Empty but valid snapshot is distinguishable from uninitialized state -> 200 OK
        let empty_payload = ExtensionSnapshotPayload {
            synced_at: 1700000001000,
            prompts: vec![],
            categories: vec![],
            subcategories: vec![],
            projects: vec![],
        };
        assert!(empty_payload.validate().is_ok());
        let v1 = shared
            .write()
            .unwrap()
            .apply_sanitized_payload(empty_payload)
            .unwrap();
        assert_eq!(v1, 1);
        let empty_ok = handle_request(
            &make_ctx("GET", "/api/v1/prompts", 47821, Some(&bearer), None),
            &shared,
            &auth,
            true,
        );
        assert_eq!(empty_ok.status_code, 200);

        // 3. Valid complete snapshot accepted atomically
        let valid_payload = ExtensionSnapshotPayload {
            synced_at: 1700000002000,
            prompts: vec![sample_prompt()],
            categories: vec![],
            subcategories: vec![],
            projects: vec![],
        };
        assert!(valid_payload.validate().is_ok());
        let v2 = shared
            .write()
            .unwrap()
            .apply_sanitized_payload(valid_payload)
            .unwrap();
        assert_eq!(v2, 2);

        // 4. Invalid payload rejected and preserves previous valid snapshot
        let bad_payload = ExtensionSnapshotPayload {
            synced_at: 0,
            prompts: vec![],
            categories: vec![],
            subcategories: vec![],
            projects: vec![],
        };
        assert!(bad_payload.validate().is_err());
        assert_eq!(shared.read().unwrap().prompts.len(), 1);
        assert_eq!(shared.read().unwrap().snapshot_version, 2);

        // 5. Lock immediately clears all collections and increments version -> 423 Locked
        let v3 = shared.write().unwrap().lock_and_clear().unwrap();
        assert_eq!(v3, 3);
        assert!(shared.read().unwrap().is_locked);
        assert!(shared.read().unwrap().prompts.is_empty());
        assert!(!shared.read().unwrap().is_initialized);

        // Snapshot sync while locked MUST be rejected (frontend cannot unlock Rust)
        let locked_sync =
            shared
                .write()
                .unwrap()
                .apply_sanitized_payload(ExtensionSnapshotPayload {
                    synced_at: 1700000003000,
                    prompts: vec![sample_prompt()],
                    categories: vec![],
                    subcategories: vec![],
                    projects: vec![],
                });
        assert!(locked_sync.is_err());

        let locked_http = handle_request(
            &make_ctx("GET", "/api/v1/prompts", 47821, Some(&bearer), None),
            &shared,
            &auth,
            true,
        );
        assert_eq!(locked_http.status_code, 423);

        // 6. Unlock does NOT expose old snapshot -> stays 503 until fresh sync
        shared.write().unwrap().unlock();
        let after_unlock = handle_request(
            &make_ctx("GET", "/api/v1/prompts", 47821, Some(&bearer), None),
            &shared,
            &auth,
            true,
        );
        assert_eq!(after_unlock.status_code, 503);

        // 7. Fresh snapshot after unlock restores access -> 200 OK
        let v4 = shared
            .write()
            .unwrap()
            .apply_sanitized_payload(ExtensionSnapshotPayload {
                synced_at: 1700000004000,
                prompts: vec![sample_prompt()],
                categories: vec![],
                subcategories: vec![],
                projects: vec![],
            })
            .unwrap();
        assert_eq!(v4, 4);
        let restored = handle_request(
            &make_ctx("GET", "/api/v1/prompts", 47821, Some(&bearer), None),
            &shared,
            &auth,
            true,
        );
        assert_eq!(restored.status_code, 200);
        assert!(restored.body.contains("TOP_SECRET_PROMPT_BODY"));

        // 8. Version overflow handled safely without wrapping
        shared.write().unwrap().snapshot_version = u64::MAX;
        assert!(shared.write().unwrap().lock_and_clear().is_err());
    }

    #[test]
    fn test_phase1d2_origin_schema_validation_and_bounds() {
        // Valid empty & valid dev/prod
        let empty = PersistedOriginConfig::default();
        assert!(empty.validate().is_ok());

        let valid = PersistedOriginConfig {
            schema_version: 1,
            dev_origins: vec!["chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_string()],
            prod_origins: vec!["chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".to_string()],
        };
        assert!(valid.validate().is_ok());

        // Unsupported schema version
        let bad_ver = PersistedOriginConfig {
            schema_version: 2,
            ..Default::default()
        };
        assert!(bad_ver.validate().is_err());

        // Unknown JSON field rejected by deny_unknown_fields
        let unknown_json = r#"{"schemaVersion":1,"devOrigins":[],"prodOrigins":[],"token":"leak"}"#;
        assert!(serde_json::from_str::<PersistedOriginConfig>(unknown_json).is_err());

        // Invalid formats rejected (moz-extension, wildcard, slash, path, port, whitespace)
        let bad_origins = [
            "moz-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "chrome-extension://*",
            "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/",
            "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/popup.html",
            "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:443",
            " chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "https://evil.example",
            "",
        ];
        for bad in bad_origins {
            let cfg = PersistedOriginConfig {
                schema_version: 1,
                dev_origins: vec![bad.to_string()],
                prod_origins: vec![],
            };
            assert!(cfg.validate().is_err(), "Origin '{}' must be rejected", bad);
        }

        // Duplicate within dev, within prod, and across dev/prod
        let dup_cross = PersistedOriginConfig {
            schema_version: 1,
            dev_origins: vec!["chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_string()],
            prod_origins: vec!["chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_string()],
        };
        assert!(dup_cross.validate().is_err());

        // More than 32 entries rejected
        let too_many: Vec<String> = (0..=MAX_TOTAL_ORIGINS)
            .map(|i| format!("chrome-extension://ext{:029}", i))
            .collect();
        let over_cfg = PersistedOriginConfig {
            schema_version: 1,
            dev_origins: too_many,
            prod_origins: vec![],
        };
        assert!(over_cfg.validate().is_err());
    }

    #[test]
    fn test_phase1d2_file_persistence_corruption_and_restart_reload() {
        let tmp_dir =
            std::env::temp_dir().join(format!("prompty_phase1d2_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        let file_store = Arc::new(FileOriginConfigStore::new(tmp_dir.clone()));

        // 1. Missing file loads empty without creating a file
        assert_eq!(file_store.load_config().unwrap(), None);
        assert!(!file_store.config_path().exists());

        // 2. Register dev + prod origins, verify atomic write & restart reload
        let cred_store: Arc<dyn CredentialStore> = Arc::new(InMemoryCredentialStore::new());
        let auth1 = AuthManager::new(Arc::clone(&cred_store), file_store.clone());
        let init = auth1.initialize_pairing().unwrap();

        let dev_origin = "chrome-extension://devextensionid123456789012345678".to_string();
        let prod_origin = "chrome-extension://prodextensionid12345678901234567".to_string();

        let s1 = auth1
            .register_origin(dev_origin.clone(), OriginEnvironment::Dev)
            .unwrap();
        assert_eq!(s1.dev_origins, vec![dev_origin.clone()]);
        assert!(s1.prod_origins.is_empty());

        let s2 = auth1
            .register_origin(prod_origin.clone(), OriginEnvironment::Prod)
            .unwrap();
        assert_eq!(s2.prod_origins, vec![prod_origin.clone()]);

        // Duplicate registration rejected
        assert!(auth1
            .register_origin(dev_origin.clone(), OriginEnvironment::Prod)
            .is_err());

        // Verify JSON contains NO pairing token
        let raw_json = std::fs::read_to_string(file_store.config_path()).unwrap();
        assert!(!raw_json.contains(&init.token));

        // 3. Simulated restart: new AuthManager loads persisted origins & token independently
        let auth2 = AuthManager::new(Arc::clone(&cred_store), file_store.clone());
        let reloaded = auth2.pairing_status();
        assert!(reloaded.paired);
        assert_eq!(reloaded.dev_origins, vec![dev_origin.clone()]);
        assert_eq!(reloaded.prod_origins, vec![prod_origin.clone()]);
        assert!(auth2.check_origin(&[dev_origin.clone()]).is_ok());
        assert!(auth2.check_origin(&[prod_origin.clone()]).is_ok());

        // 4. Remove origin takes effect immediately & unknown removal fails
        auth2.remove_origin(&dev_origin).unwrap();
        assert!(auth2.check_origin(&[dev_origin.clone()]).is_err());
        assert!(auth2.remove_origin(&dev_origin).is_err());
        // Token still valid after origin removal
        assert!(auth2
            .authenticate_request(&[format!("Bearer {}", init.token)])
            .is_ok());

        // 5. Corrupt JSON fails closed & preserves corrupt file untouched
        let corrupt_bytes = "{ invalid json !!!";
        std::fs::write(file_store.config_path(), corrupt_bytes).unwrap();
        let auth_corrupt = AuthManager::new(Arc::clone(&cred_store), file_store.clone());
        let c_status = auth_corrupt.pairing_status();
        assert!(c_status.allowed_origins.is_empty());
        assert!(c_status.origin_config_error.is_some());
        assert!(auth_corrupt.check_origin(&[prod_origin.clone()]).is_err());
        assert_eq!(
            std::fs::read_to_string(file_store.config_path()).unwrap(),
            corrupt_bytes
        );

        // 6. Oversized (> 16 KB) config fails closed
        let huge = " ".repeat((MAX_ORIGIN_CONFIG_BYTES as usize) + 64);
        std::fs::write(file_store.config_path(), huge).unwrap();
        assert!(file_store.load_config().is_err());

        // 7. Failing origin store fails closed and preserves active state
        let auth_fail = AuthManager::new(
            Arc::new(InMemoryCredentialStore::new()),
            Arc::new(FailingOriginConfigStore),
        );
        assert!(auth_fail.pairing_status().origin_config_error.is_some());
        assert!(auth_fail
            .register_origin(dev_origin, OriginEnvironment::Dev)
            .is_err());
        assert!(auth_fail.pairing_status().allowed_origins.is_empty());

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_default_bridge_configuration_and_snapshot_version() {
        let cfg = ExtensionBridgeConfig::default();
        assert!(!cfg.enabled);
        assert_eq!(cfg.host, LOOPBACK_HOST);
        assert_eq!(cfg.port, DEFAULT_BRIDGE_PORT);
        assert_eq!(cfg.bind_addr(), "127.0.0.1:47821");

        let mut snap = ExtensionSnapshot::default();
        let v1 = snap.apply_update(vec![sample_prompt()], vec![], vec![], vec![], false, 1000);
        assert_eq!(v1, 1);
    }

    #[test]
    fn test_methods_options_unknown_routes_and_lifecycle() {
        let shared = new_shared_snapshot();
        {
            let mut guard = shared.write().unwrap();
            guard.apply_update(vec![], vec![], vec![], vec![], false, 1000);
        }
        let auth = Arc::new(new_test_auth());

        for method in ["POST", "PUT", "PATCH", "DELETE"] {
            let ctx = make_ctx(method, "/api/v1/prompts", 47821, None, None);
            let res = handle_request(&ctx, &shared, &auth, true);
            assert_eq!(res.status_code, 405);
        }

        let opt_ctx = make_ctx("OPTIONS", "/api/v1/prompts", 47821, None, None);
        assert_eq!(
            handle_request(&opt_ctx, &shared, &auth, true).status_code,
            204
        );

        let unknown_ctx = make_ctx("GET", "/api/v1/unknown", 47821, None, None);
        assert_eq!(
            handle_request(&unknown_ctx, &shared, &auth, true).status_code,
            404
        );

        let controller1 = BridgeServerController::new(shared.clone(), Arc::clone(&auth));
        let started = controller1
            .start(Some(0))
            .expect("Bridge should start on 127.0.0.1:0");
        assert!(started.running);
        assert_eq!(started.host, "127.0.0.1");

        // Duplicate start idempotency
        let dup = controller1.start(Some(0)).unwrap();
        assert_eq!(dup.port, started.port);

        // Live loopback HTTP GET /api/v1/health with valid Host header
        let mut stream = TcpStream::connect(format!("127.0.0.1:{}", started.port)).unwrap();
        let req = format!(
            "GET /api/v1/health HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
            started.port
        );
        stream.write_all(req.as_bytes()).unwrap();
        let mut buf = String::new();
        stream.read_to_string(&mut buf).unwrap();
        assert!(buf.contains("200 OK"));
        assert!(buf.contains("\"status\":\"ok\""));

        // Port conflict
        let controller2 = BridgeServerController::new(shared, auth);
        assert!(controller2.start(Some(started.port)).is_err());

        // Graceful shutdown
        let stopped = controller1.stop().unwrap();
        assert!(!stopped.running);
    }

    #[test]
    fn test_stage3b2_post_capture_auth_validation_idempotency_and_ack() {
        use super::routes::handle_capture_post;
        use super::state::{CaptureAck, CaptureBroker};
        use std::time::Duration;

        let shared = new_shared_snapshot();
        let auth = new_test_auth();
        let token = auth.initialize_pairing().unwrap().token;
        let origin = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        auth.set_allowed_origins(vec![origin.to_string()]).unwrap();
        let broker = Arc::new(CaptureBroker::new());

        let valid_body = r#"{"clientRequestId":"req-001","title":"Saved Idea","content":"Hello from AI","tags":["captured"]}"#;

        // 1. Missing/invalid auth -> 401
        let unauth_ctx = make_ctx("POST", "/api/v1/prompts", 47821, None, Some(origin));
        let r_unauth = handle_capture_post(&unauth_ctx, Some("application/json"), valid_body, false, &shared, &auth, &broker, |_| Ok(()), Duration::from_millis(50));
        assert_eq!(r_unauth.status_code, 401);

        // 2. Unpaired origin -> 403
        let bearer = format!("Bearer {}", token);
        let bad_origin_ctx = make_ctx("POST", "/api/v1/prompts", 47821, Some(&bearer), Some("https://evil.example"));
        let r_origin = handle_capture_post(&bad_origin_ctx, Some("application/json"), valid_body, false, &shared, &auth, &broker, |_| Ok(()), Duration::from_millis(50));
        assert_eq!(r_origin.status_code, 403);

        // 3. Desktop locked -> 423
        shared.write().unwrap().is_locked = true;
        let ok_ctx = make_ctx("POST", "/api/v1/prompts", 47821, Some(&bearer), Some(origin));
        let r_locked = handle_capture_post(&ok_ctx, Some("application/json"), valid_body, false, &shared, &auth, &broker, |_| Ok(()), Duration::from_millis(50));
        assert_eq!(r_locked.status_code, 423);
        shared.write().unwrap().is_locked = false;

        // 4. Invalid Content-Type -> 415
        let r_ct = handle_capture_post(&ok_ctx, Some("text/plain"), valid_body, false, &shared, &auth, &broker, |_| Ok(()), Duration::from_millis(50));
        assert_eq!(r_ct.status_code, 415);

        // 5. Oversized body (>64 KiB) -> 413
        let r_big = handle_capture_post(&ok_ctx, Some("application/json"), "", true, &shared, &auth, &broker, |_| Ok(()), Duration::from_millis(50));
        assert_eq!(r_big.status_code, 413);

        // 6. Unknown JSON field (deny_unknown_fields) -> 400
        let unknown_field_body = r#"{"clientRequestId":"req-u","title":"T","content":"C","evil":true}"#;
        let r_unknown = handle_capture_post(&ok_ctx, Some("application/json"), unknown_field_body, false, &shared, &auth, &broker, |_| Ok(()), Duration::from_millis(50));
        assert_eq!(r_unknown.status_code, 400);

        // 7. Valid create + synchronous persistence ACK -> 201 Created
        let b_clone = Arc::clone(&broker);
        let r_created = handle_capture_post(
            &ok_ctx,
            Some("application/json"),
            valid_body,
            false,
            &shared,
            &auth,
            &broker,
            move |ev| {
                b_clone.complete_ack(CaptureAck {
                    correlation_id: ev.correlation_id,
                    ok: true,
                    prompt_id: Some("prompt_123".to_string()),
                    error_code: None,
                    error: None,
                })
            },
            Duration::from_millis(200),
        );
        assert_eq!(r_created.status_code, 201);
        assert!(r_created.body.contains("\"promptId\":\"prompt_123\""));
        assert!(r_created.body.contains("\"duplicate\":false"));

        // 8. Duplicate idempotent replay -> 200 OK with duplicate: true
        let r_dup = handle_capture_post(&ok_ctx, Some("application/json"), valid_body, false, &shared, &auth, &broker, |_| Ok(()), Duration::from_millis(50));
        assert_eq!(r_dup.status_code, 200);
        assert!(r_dup.body.contains("\"duplicate\":true"));

        // 9. Same clientRequestId with different payload -> 409 IDEMPOTENCY_KEY_MISMATCH
        let mismatch_body = r#"{"clientRequestId":"req-001","title":"Different","content":"Different"}"#;
        let r_mis = handle_capture_post(&ok_ctx, Some("application/json"), mismatch_body, false, &shared, &auth, &broker, |_| Ok(()), Duration::from_millis(50));
        assert_eq!(r_mis.status_code, 409);

        // 10. Desktop persistence rejection -> 400
        let rej_body = r#"{"clientRequestId":"req-rej","title":"Bad Cat","content":"Text","categoryId":"nonexistent"}"#;
        let b_rej = Arc::clone(&broker);
        let r_rej = handle_capture_post(
            &ok_ctx,
            Some("application/json"),
            rej_body,
            false,
            &shared,
            &auth,
            &broker,
            move |ev| {
                b_rej.complete_ack(CaptureAck {
                    correlation_id: ev.correlation_id,
                    ok: false,
                    prompt_id: None,
                    error_code: Some("INVALID_PAYLOAD".to_string()),
                    error: Some("Invalid category".to_string()),
                })
            },
            Duration::from_millis(200),
        );
        assert_eq!(r_rej.status_code, 400);

        // 11. ACK timeout -> 504 GATEWAY_TIMEOUT
        let timeout_body = r#"{"clientRequestId":"req-to","title":"Timeout","content":"Text"}"#;
        let r_to = handle_capture_post(&ok_ctx, Some("application/json"), timeout_body, false, &shared, &auth, &broker, |_| Ok(()), Duration::from_millis(20));
        assert_eq!(r_to.status_code, 504);
    }
}
