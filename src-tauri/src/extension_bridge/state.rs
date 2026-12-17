use serde::{Deserialize, Serialize};
use std::sync::{Arc, RwLock};

pub const EXTENSION_API_VERSION: &str = "1.0";
pub const LOOPBACK_HOST: &str = "127.0.0.1";
pub const DEFAULT_BRIDGE_PORT: u16 = 47821;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExtensionPromptVersion {
    pub id: String,
    pub version_number: u32,
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub change_summary: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExtensionPrompt {
    pub id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub category: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subcategory_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subcategory_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_color: Option<String>,
    pub is_favorite: bool,
    pub is_archived: bool,
    pub current_version: u32,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_content: Option<String>,
    pub tags: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_direction: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub versions: Option<Vec<ExtensionPromptVersion>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExtensionCategory {
    pub id: String,
    pub name: String,
    pub sort_order: i32,
    pub is_default: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExtensionSubcategory {
    pub id: String,
    pub category_id: String,
    pub name: String,
    pub sort_order: i32,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExtensionProject {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub color: String,
    pub icon: String,
    pub sort_order: i32,
    pub is_default: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt_count: Option<u32>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// Sanitized snapshot payload pushed from the Desktop React app to Rust.
/// Security invariant: Does NOT contain `is_locked`, tokens, secrets, `folder_name`, or paths.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionSnapshotPayload {
    pub synced_at: i64,
    pub prompts: Vec<ExtensionPrompt>,
    pub categories: Vec<ExtensionCategory>,
    pub subcategories: Vec<ExtensionSubcategory>,
    pub projects: Vec<ExtensionProject>,
}

impl ExtensionSnapshotPayload {
    /// Validates the entire payload before acquiring the snapshot write lock.
    pub fn validate(&self) -> Result<(), String> {
        if self.synced_at <= 0 {
            return Err("Invalid syncedAt timestamp".to_string());
        }
        if self.prompts.iter().any(|p| p.id.trim().is_empty()) {
            return Err("Prompt ID cannot be empty".to_string());
        }
        if self.categories.iter().any(|c| c.id.trim().is_empty()) {
            return Err("Category ID cannot be empty".to_string());
        }
        if self.subcategories.iter().any(|s| s.id.trim().is_empty()) {
            return Err("Subcategory ID cannot be empty".to_string());
        }
        if self.projects.iter().any(|p| p.id.trim().is_empty()) {
            return Err("Project ID cannot be empty".to_string());
        }
        Ok(())
    }
}

/// In-memory read-only snapshot of desktop library data.
/// Never persisted to disk; never contains secrets or filesystem paths.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtensionSnapshot {
    pub api_version: String,
    pub snapshot_version: u64,
    pub synced_at: Option<i64>,
    pub is_initialized: bool,
    pub is_locked: bool,
    pub prompts: Vec<ExtensionPrompt>,
    pub categories: Vec<ExtensionCategory>,
    pub subcategories: Vec<ExtensionSubcategory>,
    pub projects: Vec<ExtensionProject>,
}

impl Default for ExtensionSnapshot {
    fn default() -> Self {
        Self {
            api_version: EXTENSION_API_VERSION.to_string(),
            snapshot_version: 0,
            synced_at: None,
            is_initialized: false,
            is_locked: false,
            prompts: Vec::new(),
            categories: Vec::new(),
            subcategories: Vec::new(),
            projects: Vec::new(),
        }
    }
}

impl ExtensionSnapshot {
    /// Atomically replaces all collections from a validated sanitized payload.
    /// Rejects updates while locked and guards against version counter overflow.
    pub fn apply_sanitized_payload(
        &mut self,
        payload: ExtensionSnapshotPayload,
    ) -> Result<u64, String> {
        if self.is_locked {
            return Err("Cannot synchronize snapshot while desktop is locked".to_string());
        }
        let next_version = self
            .snapshot_version
            .checked_add(1)
            .ok_or_else(|| "Snapshot version counter overflow".to_string())?;

        self.prompts = payload.prompts;
        self.categories = payload.categories;
        self.subcategories = payload.subcategories;
        self.projects = payload.projects;
        self.synced_at = Some(payload.synced_at);
        self.is_initialized = true;
        self.snapshot_version = next_version;
        Ok(next_version)
    }

    /// Immediately marks desktop locked, clears all sensitive in-memory collections,
    /// invalidates synchronization state, and increments snapshot version safely.
    pub fn lock_and_clear(&mut self) -> Result<u64, String> {
        let next_version = self
            .snapshot_version
            .checked_add(1)
            .ok_or_else(|| "Snapshot version counter overflow".to_string())?;

        self.is_locked = true;
        self.is_initialized = false;
        self.synced_at = None;
        self.prompts.clear();
        self.categories.clear();
        self.subcategories.clear();
        self.projects.clear();
        self.snapshot_version = next_version;
        Ok(next_version)
    }

    /// Trusted unlock transition: clears lock flag but keeps `is_initialized = false`
    /// so protected endpoints remain unavailable until a fresh snapshot is synchronized.
    pub fn unlock(&mut self) {
        self.is_locked = false;
        self.is_initialized = false;
        self.synced_at = None;
    }

    /// Test fixture helper: replaces snapshot collections directly.
    #[cfg(test)]
    pub fn apply_update(
        &mut self,
        prompts: Vec<ExtensionPrompt>,
        categories: Vec<ExtensionCategory>,
        subcategories: Vec<ExtensionSubcategory>,
        projects: Vec<ExtensionProject>,
        is_locked: bool,
        synced_at: i64,
    ) -> u64 {
        self.prompts = prompts;
        self.categories = categories;
        self.subcategories = subcategories;
        self.projects = projects;
        self.is_locked = is_locked;
        self.is_initialized = true;
        self.synced_at = Some(synced_at);
        self.snapshot_version = self.snapshot_version.saturating_add(1);
        self.snapshot_version
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExtensionBridgeConfig {
    pub enabled: bool,
    pub host: String,
    pub port: u16,
}

impl Default for ExtensionBridgeConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            host: LOOPBACK_HOST.to_string(),
            port: DEFAULT_BRIDGE_PORT,
        }
    }
}

impl ExtensionBridgeConfig {
    #[cfg(test)]
    pub fn bind_addr(&self) -> String {
        format!("{}:{}", LOOPBACK_HOST, self.port)
    }
}

/// Non-sensitive runtime status returned to Tauri Desktop Settings (IPC-only, never exposed on HTTP health).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionBridgeStatus {
    pub running: bool,
    pub enabled: bool,
    pub host: String,
    pub port: u16,
    pub is_locked: bool,
    pub snapshot_version: u64,
    pub last_synced_at: Option<i64>,
    pub prompt_count: usize,
    pub last_error: Option<String>,
}

pub type SharedSnapshot = Arc<RwLock<ExtensionSnapshot>>;

pub fn new_shared_snapshot() -> SharedSnapshot {
    Arc::new(RwLock::new(ExtensionSnapshot::default()))
}
