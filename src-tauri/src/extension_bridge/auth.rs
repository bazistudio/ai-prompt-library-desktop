use super::origin_store::{
    OriginConfigStore, OriginEnvironment, PersistedOriginConfig, ORIGIN_CONFIG_SCHEMA_VERSION,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const TOKEN_BYTES: usize = 32; // 256 bits of CSPRNG entropy
pub const TOKEN_HEX_LEN: usize = TOKEN_BYTES * 2;
const KEYRING_SERVICE: &str = "com.bazistudio.aipromptlibrary.extension_bridge";
const KEYRING_ACCOUNT: &str = "pairing_token_v1";

/// Abstraction over OS-protected persistent credential storage.
/// Production uses Windows Credential Manager (`keyring` with `windows-native`).
/// Tests use isolated in-memory or failing stores without touching real OS credentials.
pub trait CredentialStore: Send + Sync {
    fn load_secret(&self) -> Result<Option<String>, String>;
    fn save_secret(&self, secret: &str) -> Result<(), String>;
    fn delete_secret(&self) -> Result<(), String>;
}

/// Windows Credential Manager backed store via `keyring`.
pub struct WindowsCredentialStore {
    service: String,
    account: String,
}

impl WindowsCredentialStore {
    pub fn new() -> Self {
        Self {
            service: KEYRING_SERVICE.to_string(),
            account: KEYRING_ACCOUNT.to_string(),
        }
    }
}

impl Default for WindowsCredentialStore {
    fn default() -> Self {
        Self::new()
    }
}

impl CredentialStore for WindowsCredentialStore {
    fn load_secret(&self) -> Result<Option<String>, String> {
        let entry = keyring::Entry::new(&self.service, &self.account)
            .map_err(|_| "Credential store unavailable".to_string())?;
        match entry.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err("Failed to read credential from OS store".to_string()),
        }
    }

    fn save_secret(&self, secret: &str) -> Result<(), String> {
        let entry = keyring::Entry::new(&self.service, &self.account)
            .map_err(|_| "Credential store unavailable".to_string())?;
        entry
            .set_password(secret)
            .map_err(|_| "Failed to save credential to OS store".to_string())
    }

    fn delete_secret(&self) -> Result<(), String> {
        let entry = keyring::Entry::new(&self.service, &self.account)
            .map_err(|_| "Credential store unavailable".to_string())?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err("Failed to delete credential from OS store".to_string()),
        }
    }
}

/// Generates a 256-bit (32-byte) cryptographically secure random token encoded as 64 lowercase hex chars.
pub fn generate_pairing_token() -> Result<String, String> {
    let mut bytes = [0u8; TOKEN_BYTES];
    getrandom::getrandom(&mut bytes)
        .map_err(|_| "OS CSPRNG failed to generate pairing token".to_string())?;
    Ok(hex::encode(bytes))
}

/// Constant-time comparison of two token strings without early-exit secret-dependent branching.
/// Both inputs are compared in constant time over a fixed-size 64-byte buffer when valid.
pub fn constant_time_token_eq(provided: &str, expected: &str) -> bool {
    let p_bytes = provided.as_bytes();
    let e_bytes = expected.as_bytes();

    if e_bytes.len() != TOKEN_HEX_LEN {
        return false;
    }

    let len_match = p_bytes.len().ct_eq(&e_bytes.len());
    let mut p_fixed = [0u8; TOKEN_HEX_LEN];
    let copy_len = p_bytes.len().min(TOKEN_HEX_LEN);
    p_fixed[..copy_len].copy_from_slice(&p_bytes[..copy_len]);

    let bytes_match = p_fixed.ct_eq(e_bytes);
    bool::from(len_match & bytes_match)
}

/// Validates Host headers against DNS rebinding and Host-header spoofing.
/// Rejects missing, duplicated, external, or wrong-port Host headers.
pub fn validate_host(host_headers: &[String], bound_port: u16) -> Result<(), &'static str> {
    if host_headers.len() != 1 {
        return Err("Missing or duplicate Host header.");
    }

    let host = host_headers[0].trim().to_ascii_lowercase();
    let expected_ip = format!("127.0.0.1:{}", bound_port);
    let expected_localhost = format!("localhost:{}", bound_port);

    if host == expected_ip || host == expected_localhost {
        Ok(())
    } else {
        Err("Disallowed Host header.")
    }
}

use subtle::ConstantTimeEq;

/// Validates that an extension origin is a canonical Chrome extension origin
/// (`chrome-extension://<id>`) with 1–64 ASCII alphanumeric/hyphen/underscore chars
/// and no trailing slash, path, query, fragment, port, whitespace, or wildcard.
pub fn is_valid_extension_origin_format(origin: &str) -> bool {
    if origin.is_empty()
        || origin != origin.trim()
        || origin.eq_ignore_ascii_case("null")
        || origin.contains('*')
    {
        return false;
    }

    let rest = match origin.strip_prefix("chrome-extension://") {
        Some(r) => r,
        None => return false,
    };

    !rest.is_empty()
        && rest.len() <= 64
        && rest
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Validates Origin headers against the explicit paired extension allowlist.
/// - Rejects duplicate, `null`, malformed, or unpaired origins.
/// - Returns `Ok(Some(origin))` when a paired extension origin is present (for restrictive CORS).
/// - Returns `Ok(None)` when no `Origin` header is sent (e.g. non-browser local tool).
pub fn validate_origin(
    origin_headers: &[String],
    allowed_origins: &HashSet<String>,
) -> Result<Option<String>, &'static str> {
    if origin_headers.is_empty() {
        return Ok(None);
    }
    if origin_headers.len() > 1 {
        return Err("Duplicate Origin header.");
    }

    let origin = origin_headers[0].trim();
    if !is_valid_extension_origin_format(origin) {
        return Err("Malformed or disallowed Origin header.");
    }

    if allowed_origins.contains(origin) {
        Ok(Some(origin.to_string()))
    } else {
        Err("Unpaired extension Origin.")
    }
}

/// Extracts a Bearer token from `Authorization` headers.
/// Rejects missing, duplicated, or malformed headers.
pub fn extract_bearer_token(auth_headers: &[String]) -> Result<&str, &'static str> {
    if auth_headers.len() != 1 {
        return Err("Missing or duplicate Authorization header.");
    }

    let raw = auth_headers[0].trim();
    let token = raw
        .strip_prefix("Bearer ")
        .ok_or("Malformed Authorization header.")?
        .trim();

    if token.is_empty() || token.contains(char::is_whitespace) {
        return Err("Malformed Bearer token.");
    }

    Ok(token)
}

/// O(1)-memory bounded fixed-window rate limiter for auth failures and malformed requests.
/// Automatically resets after `window` expires so legitimate users are never permanently locked out.
#[derive(Debug)]
pub struct AuthRateLimiter {
    max_failures: u32,
    window: Duration,
    window_start: Instant,
    failure_count: u32,
}

impl AuthRateLimiter {
    pub fn new(max_failures: u32, window: Duration) -> Self {
        Self {
            max_failures,
            window,
            window_start: Instant::now(),
            failure_count: 0,
        }
    }

    fn refresh_window(&mut self) {
        if self.window_start.elapsed() >= self.window {
            self.window_start = Instant::now();
            self.failure_count = 0;
        }
    }

    pub fn is_rate_limited(&mut self) -> bool {
        self.refresh_window();
        self.failure_count >= self.max_failures
    }

    pub fn record_failure(&mut self) {
        self.refresh_window();
        self.failure_count = self.failure_count.saturating_add(1);
    }

    pub fn reset(&mut self) {
        self.window_start = Instant::now();
        self.failure_count = 0;
    }
}

/// Non-sensitive pairing status returned to Desktop Settings (NEVER includes the secret token).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionPairingStatus {
    pub paired: bool,
    pub dev_origins: Vec<String>,
    pub prod_origins: Vec<String>,
    pub allowed_origins: Vec<String>,
    pub credential_store_available: bool,
    pub origin_config_error: Option<String>,
}

/// One-time pairing initialization/rotation response returned ONLY on explicit user action.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PairingBootstrapResponse {
    pub token: String,
    pub status: ExtensionPairingStatus,
}

struct AuthInner {
    active_token: Option<String>,
    dev_origins: HashSet<String>,
    prod_origins: HashSet<String>,
    store_available: bool,
    origin_config_error: Option<String>,
    rate_limiter: AuthRateLimiter,
}

/// Manages pairing token lifecycle, OS credential persistence, persistent origin allowlist, and rate limiting.
pub struct AuthManager {
    store: Arc<dyn CredentialStore>,
    origin_store: Arc<dyn OriginConfigStore>,
    inner: Mutex<AuthInner>,
}

impl AuthManager {
    pub fn new(store: Arc<dyn CredentialStore>, origin_store: Arc<dyn OriginConfigStore>) -> Self {
        let (active_token, store_available) = match store.load_secret() {
            Ok(Some(secret)) if secret.len() == TOKEN_HEX_LEN => (Some(secret), true),
            Ok(_) => (None, true),
            // Fail closed if OS credential store is unavailable.
            Err(_) => (None, false),
        };

        let (dev_origins, prod_origins, origin_config_error) = match origin_store.load_config() {
            Ok(Some(cfg)) => (
                cfg.dev_origins.into_iter().collect(),
                cfg.prod_origins.into_iter().collect(),
                None,
            ),
            Ok(None) => (HashSet::new(), HashSet::new(), None),
            // Fail closed on corrupt, unsupported, or unreadable origin config.
            Err(err) => (HashSet::new(), HashSet::new(), Some(err)),
        };

        Self {
            store,
            origin_store,
            inner: Mutex::new(AuthInner {
                active_token,
                dev_origins,
                prod_origins,
                store_available,
                origin_config_error,
                rate_limiter: AuthRateLimiter::new(10, Duration::from_secs(60)),
            }),
        }
    }

    #[cfg(test)]
    pub fn with_rate_limit(
        store: Arc<dyn CredentialStore>,
        origin_store: Arc<dyn OriginConfigStore>,
        max_failures: u32,
        window: Duration,
    ) -> Self {
        let mgr = Self::new(store, origin_store);
        if let Ok(mut guard) = mgr.inner.lock() {
            guard.rate_limiter = AuthRateLimiter::new(max_failures, window);
        }
        mgr
    }

    /// Initializes a new persistent 256-bit pairing token ONLY when no active pairing exists.
    /// Fails safely if already paired without modifying or invalidating the existing token.
    /// Holds the state lock across check-and-persist to prevent concurrent initialization races.
    pub fn initialize_pairing(&self) -> Result<PairingBootstrapResponse, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Authentication state lock poisoned".to_string())?;

        if guard.active_token.is_some() {
            return Err(
                "Pairing is already initialized. Use explicit rotation to replace the active token."
                    .to_string(),
            );
        }

        let new_token = generate_pairing_token()?;
        if let Err(err) = self.store.save_secret(&new_token) {
            guard.store_available = false;
            return Err(err);
        }

        guard.active_token = Some(new_token.clone());
        guard.store_available = true;
        guard.rate_limiter.reset();

        let status = Self::status_from_guard(&guard);
        Ok(PairingBootstrapResponse {
            token: new_token,
            status,
        })
    }

    /// Explicitly rotates the persistent 256-bit pairing token, immediately invalidating
    /// any previous token. Fails closed if OS credential storage is unavailable.
    pub fn rotate_token(&self) -> Result<PairingBootstrapResponse, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Authentication state lock poisoned".to_string())?;

        let new_token = generate_pairing_token()?;
        if let Err(err) = self.store.save_secret(&new_token) {
            guard.store_available = false;
            return Err(err);
        }

        guard.active_token = Some(new_token.clone());
        guard.store_available = true;
        guard.rate_limiter.reset();

        let status = Self::status_from_guard(&guard);
        Ok(PairingBootstrapResponse {
            token: new_token,
            status,
        })
    }

    /// Revokes the active pairing token from both OS Credential Manager and memory immediately.
    pub fn revoke_token(&self) -> Result<ExtensionPairingStatus, String> {
        // Clear in-memory token first so revocation takes effect immediately even if OS delete errors.
        {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| "Authentication state lock poisoned".to_string())?;
            guard.active_token = None;
            guard.rate_limiter.reset();
        }

        if let Err(err) = self.store.delete_secret() {
            if let Ok(mut guard) = self.inner.lock() {
                guard.store_available = false;
            }
            return Err(err);
        }

        let guard = self
            .inner
            .lock()
            .map_err(|_| "Authentication state lock poisoned".to_string())?;
        Ok(Self::status_from_guard(&guard))
    }

    fn build_persisted_config(
        dev_set: &HashSet<String>,
        prod_set: &HashSet<String>,
    ) -> PersistedOriginConfig {
        let mut dev_origins: Vec<String> = dev_set.iter().cloned().collect();
        dev_origins.sort();
        let mut prod_origins: Vec<String> = prod_set.iter().cloned().collect();
        prod_origins.sort();
        PersistedOriginConfig {
            schema_version: ORIGIN_CONFIG_SCHEMA_VERSION,
            dev_origins,
            prod_origins,
        }
    }

    /// Registers one exact canonical Chrome extension origin in either Dev or Prod environment.
    /// Validates and persists before updating active in-memory authorization.
    pub fn register_origin(
        &self,
        origin: String,
        env: OriginEnvironment,
    ) -> Result<ExtensionPairingStatus, String> {
        if !is_valid_extension_origin_format(&origin) {
            return Err("Invalid canonical Chrome extension origin format".to_string());
        }

        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Authentication state lock poisoned".to_string())?;

        if guard.dev_origins.contains(&origin) || guard.prod_origins.contains(&origin) {
            return Err("Origin is already registered".to_string());
        }

        let mut next_dev = guard.dev_origins.clone();
        let mut next_prod = guard.prod_origins.clone();
        match env {
            OriginEnvironment::Dev => {
                next_dev.insert(origin);
            }
            OriginEnvironment::Prod => {
                next_prod.insert(origin);
            }
        }

        let candidate = Self::build_persisted_config(&next_dev, &next_prod);
        candidate.validate()?;
        self.origin_store.save_config(&candidate)?;

        guard.dev_origins = next_dev;
        guard.prod_origins = next_prod;
        guard.origin_config_error = None;
        Ok(Self::status_from_guard(&guard))
    }

    /// Removes a previously authorized origin from whichever environment contains it.
    /// Persists before updating active in-memory authorization; takes effect immediately.
    pub fn remove_origin(&self, origin: &str) -> Result<ExtensionPairingStatus, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Authentication state lock poisoned".to_string())?;

        let mut next_dev = guard.dev_origins.clone();
        let mut next_prod = guard.prod_origins.clone();
        let removed = next_dev.remove(origin) || next_prod.remove(origin);
        if !removed {
            return Err("Origin is not registered".to_string());
        }

        let candidate = Self::build_persisted_config(&next_dev, &next_prod);
        candidate.validate()?;
        self.origin_store.save_config(&candidate)?;

        guard.dev_origins = next_dev;
        guard.prod_origins = next_prod;
        guard.origin_config_error = None;
        Ok(Self::status_from_guard(&guard))
    }

    /// Replaces the explicit paired extension origin allowlist (persists as devOrigins).
    pub fn set_allowed_origins(
        &self,
        origins: Vec<String>,
    ) -> Result<ExtensionPairingStatus, String> {
        let mut next_dev = HashSet::new();
        for origin in origins {
            if !is_valid_extension_origin_format(&origin) {
                return Err("Invalid canonical Chrome extension origin format".to_string());
            }
            if !next_dev.insert(origin) {
                return Err("Duplicate origin in allowlist".to_string());
            }
        }
        let next_prod = HashSet::new();

        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Authentication state lock poisoned".to_string())?;

        let candidate = Self::build_persisted_config(&next_dev, &next_prod);
        candidate.validate()?;
        self.origin_store.save_config(&candidate)?;

        guard.dev_origins = next_dev;
        guard.prod_origins = next_prod;
        guard.origin_config_error = None;
        Ok(Self::status_from_guard(&guard))
    }

    /// Returns non-sensitive pairing status (NEVER exposes secret token material).
    pub fn pairing_status(&self) -> ExtensionPairingStatus {
        match self.inner.lock() {
            Ok(guard) => Self::status_from_guard(&guard),
            Err(_) => ExtensionPairingStatus {
                paired: false,
                dev_origins: Vec::new(),
                prod_origins: Vec::new(),
                allowed_origins: Vec::new(),
                credential_store_available: false,
                origin_config_error: Some("Authentication state unavailable".to_string()),
            },
        }
    }

    fn status_from_guard(guard: &AuthInner) -> ExtensionPairingStatus {
        let mut dev_origins: Vec<String> = guard.dev_origins.iter().cloned().collect();
        dev_origins.sort();
        let mut prod_origins: Vec<String> = guard.prod_origins.iter().cloned().collect();
        prod_origins.sort();
        let mut allowed_origins: Vec<String> = dev_origins
            .iter()
            .chain(prod_origins.iter())
            .cloned()
            .collect();
        allowed_origins.sort();

        ExtensionPairingStatus {
            paired: guard.active_token.is_some(),
            dev_origins,
            prod_origins,
            allowed_origins,
            credential_store_available: guard.store_available,
            origin_config_error: guard.origin_config_error.clone(),
        }
    }

    pub fn check_origin(&self, origin_headers: &[String]) -> Result<Option<String>, &'static str> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| "Authentication unavailable.")?;
        let combined: HashSet<String> = guard
            .dev_origins
            .union(&guard.prod_origins)
            .cloned()
            .collect();
        validate_origin(origin_headers, &combined)
    }

    /// Authenticates `Authorization: Bearer <token>` in constant time.
    /// - A valid Bearer token is never denied service by prior unauthenticated failures.
    /// - Missing, malformed, or incorrect Bearer credentials are subject to bounded rate limiting (`429`).
    pub fn authenticate_request(&self, auth_headers: &[String]) -> Result<(), &'static str> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Authentication unavailable.")?;

        if let Ok(provided) = extract_bearer_token(auth_headers) {
            if let Some(expected) = guard.active_token.as_deref() {
                if constant_time_token_eq(provided, expected) {
                    return Ok(());
                }
            }
        }

        if guard.rate_limiter.is_rate_limited() {
            return Err("RATE_LIMITED");
        }

        guard.rate_limiter.record_failure();
        Err("UNAUTHORIZED")
    }
}
