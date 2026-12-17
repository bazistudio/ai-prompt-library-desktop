use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use super::auth::is_valid_extension_origin_format;

pub const ORIGIN_CONFIG_SCHEMA_VERSION: u32 = 1;
pub const ORIGIN_CONFIG_FILE_NAME: &str = "extension-bridge-config.json";
pub const MAX_ORIGIN_CONFIG_BYTES: u64 = 16 * 1024; // 16 KB
pub const MAX_TOTAL_ORIGINS: usize = 32;

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum OriginEnvironment {
    Dev,
    Prod,
}

/// Smallest secure schema for persistent paired browser-extension origins.
/// Security invariant: Never stores pairing tokens, secrets, prompt data, or filesystem paths.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PersistedOriginConfig {
    pub schema_version: u32,
    pub dev_origins: Vec<String>,
    pub prod_origins: Vec<String>,
}

impl Default for PersistedOriginConfig {
    fn default() -> Self {
        Self {
            schema_version: ORIGIN_CONFIG_SCHEMA_VERSION,
            dev_origins: Vec::new(),
            prod_origins: Vec::new(),
        }
    }
}

impl PersistedOriginConfig {
    /// Validates schema version, bounds, canonical Chrome extension origin syntax,
    /// and uniqueness within and across dev/prod environments.
    pub fn validate(&self) -> Result<(), String> {
        if self.schema_version != ORIGIN_CONFIG_SCHEMA_VERSION {
            return Err(format!(
                "Unsupported origin configuration schemaVersion: {}",
                self.schema_version
            ));
        }

        let total = self
            .dev_origins
            .len()
            .saturating_add(self.prod_origins.len());
        if total > MAX_TOTAL_ORIGINS {
            return Err(format!(
                "Origin configuration exceeds maximum of {} origins",
                MAX_TOTAL_ORIGINS
            ));
        }

        let mut seen = HashSet::with_capacity(total);

        for origin in &self.dev_origins {
            if origin != origin.trim() || !is_valid_extension_origin_format(origin) {
                return Err("Invalid canonical origin in devOrigins".to_string());
            }
            if !seen.insert(origin.as_str()) {
                return Err("Duplicate origin in devOrigins".to_string());
            }
        }

        for origin in &self.prod_origins {
            if origin != origin.trim() || !is_valid_extension_origin_format(origin) {
                return Err("Invalid canonical origin in prodOrigins".to_string());
            }
            if !seen.insert(origin.as_str()) {
                return Err(
                    "Duplicate origin in prodOrigins or across dev/prod environments".to_string(),
                );
            }
        }

        Ok(())
    }
}

/// Abstraction over persistent paired-origin configuration storage.
pub trait OriginConfigStore: Send + Sync {
    /// Loads and validates persisted configuration.
    /// Returns `Ok(None)` when the file does not exist (normal first-run state).
    /// Returns `Err(...)` on corruption, unsupported schema, oversize, or I/O error (fail closed).
    fn load_config(&self) -> Result<Option<PersistedOriginConfig>, String>;

    /// Atomically persists a validated configuration.
    fn save_config(&self, config: &PersistedOriginConfig) -> Result<(), String>;
}

/// Production file-backed origin store under Tauri's `app_config_dir()`.
pub struct FileOriginConfigStore {
    config_dir: PathBuf,
}

impl FileOriginConfigStore {
    pub fn new(config_dir: PathBuf) -> Self {
        Self { config_dir }
    }

    pub fn config_path(&self) -> PathBuf {
        self.config_dir.join(ORIGIN_CONFIG_FILE_NAME)
    }
}

impl OriginConfigStore for FileOriginConfigStore {
    fn load_config(&self) -> Result<Option<PersistedOriginConfig>, String> {
        let path = self.config_path();
        let meta = match fs::metadata(&path) {
            Ok(m) => m,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("Failed to inspect origin configuration file".to_string()),
        };

        if !meta.is_file() {
            return Err("Origin configuration path is not a regular file".to_string());
        }
        if meta.len() > MAX_ORIGIN_CONFIG_BYTES {
            return Err("Origin configuration file exceeds 16 KB limit".to_string());
        }

        let raw = fs::read_to_string(&path)
            .map_err(|_| "Failed to read origin configuration file".to_string())?;
        let parsed: PersistedOriginConfig = serde_json::from_str(&raw).map_err(|_| {
            "Origin configuration file contains invalid JSON or unknown fields".to_string()
        })?;
        parsed.validate()?;
        Ok(Some(parsed))
    }

    fn save_config(&self, config: &PersistedOriginConfig) -> Result<(), String> {
        config.validate()?;
        let serialized = serde_json::to_string_pretty(config)
            .map_err(|_| "Failed to serialize origin configuration".to_string())?;
        if serialized.len() as u64 > MAX_ORIGIN_CONFIG_BYTES {
            return Err("Serialized origin configuration exceeds 16 KB limit".to_string());
        }

        fs::create_dir_all(&self.config_dir)
            .map_err(|_| "Failed to create application configuration directory".to_string())?;

        let target = self.config_path();
        let seq = TEMP_COUNTER.fetch_add(1, Ordering::SeqCst);
        let temp_name = format!(
            "{}.{}.{}.tmp",
            ORIGIN_CONFIG_FILE_NAME,
            std::process::id(),
            seq
        );
        let temp_path = self.config_dir.join(temp_name);

        let write_result = (|| -> Result<(), String> {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temp_path)
                .map_err(|_| "Failed to create temporary configuration file".to_string())?;
            file.write_all(serialized.as_bytes())
                .map_err(|_| "Failed to write temporary configuration file".to_string())?;
            file.sync_all()
                .map_err(|_| "Failed to flush temporary configuration file".to_string())?;
            drop(file);

            // On Windows, Rust's std::fs::rename uses SetFileInformationByHandle(FileRenameInfo)
            // with ReplaceIfExists = TRUE, atomically replacing the target in the same directory.
            fs::rename(&temp_path, &target).map_err(|_| {
                "Failed to atomically replace origin configuration file".to_string()
            })?;
            Ok(())
        })();

        if write_result.is_err() {
            let _ = fs::remove_file(&temp_path);
        }
        write_result
    }
}

/// Fail-closed store used when Tauri `app_config_dir()` cannot be resolved.
pub struct UnavailableOriginConfigStore;

impl OriginConfigStore for UnavailableOriginConfigStore {
    fn load_config(&self) -> Result<Option<PersistedOriginConfig>, String> {
        Err("Application configuration directory is unavailable".to_string())
    }

    fn save_config(&self, _config: &PersistedOriginConfig) -> Result<(), String> {
        Err("Application configuration directory is unavailable".to_string())
    }
}
