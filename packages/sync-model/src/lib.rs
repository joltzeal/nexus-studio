//! Universal sync domain model, identifier validation, envelope summaries, and
//! hierarchical RBAC (`decide`) shared between `raccoon-sync-server` and Raccoon clients.
//!
//! Unlike single-browser sync servers that hardcode a closed set of tables, Raccoon
//! organizes synchronized data into open-ended `(namespace, collection, id)` coordinates:
//! - `core` namespace: `workspaces`, `profiles`, `folders`, `proxies`, `tags`, `templates`,
//!   `bookmarks`, `extensions`, `fingerprints`, `automation`, `script_packs`, `settings`.
//! - `sync` namespace: sync control documents (`space`, `stopped.<id>` marks, device metadata).
//! - `plugin:<plugin_id>` namespaces (e.g. `plugin:studio.account-pool`,
//!   `plugin:studio.products`, `plugin:studio.proxy-pool`, `plugin:studio.virtual-cards`):
//!   `config` plus arbitrary plugin-defined business collections (`platforms`, `accounts`,
//!   `bindings`, `products`, `mailboxes`, `cards`, `addresses`, etc.) without server code changes.

use std::cmp::Ordering;

use serde::{Deserialize, Serialize};

/// Principal ID used when an admin JWT accesses member/team routes.
pub const ADMIN_ID: &str = "admin";

/// Built-in namespace for Raccoon native workbench entities.
pub const CORE_NAMESPACE: &str = "core";

/// Built-in namespace for per-space sync coordination state (`space` doc, stop marks).
pub const SYNC_NAMESPACE: &str = "sync";

/// Prefix for plugin-owned namespaces (`plugin:<plugin_id>`).
pub const PLUGIN_NAMESPACE_PREFIX: &str = "plugin:";

/// Canonical core collection names used by Raccoon workbench adapters.
pub mod core_collections {
    pub const WORKSPACES: &str = "workspaces";
    pub const PROFILES: &str = "profiles";
    pub const FOLDERS: &str = "folders";
    pub const PROXIES: &str = "proxies";
    pub const TAGS: &str = "tags";
    pub const TEMPLATES: &str = "templates";
    pub const BOOKMARKS: &str = "bookmarks";
    pub const EXTENSIONS: &str = "extensions";
    pub const FINGERPRINTS: &str = "fingerprints";
    pub const AUTOMATION: &str = "automation";
    pub const SCRIPT_PACKS: &str = "script_packs";
    pub const SETTINGS: &str = "settings";
}

/// Canonical primary streaming blob kinds attached to `core` collections.
pub mod core_blob_kinds {
    pub const SESSION: &str = "session";
    pub const PACKAGE: &str = "package";
    pub const SCRIPT_PACK: &str = "script_pack";
}

/// Return the primary streaming blob kind owned by `(namespace, collection)`, if any.
pub fn primary_blob_kind(namespace: &str, collection: &str) -> Option<&'static str> {
    match (namespace, collection) {
        (CORE_NAMESPACE, core_collections::PROFILES) => Some(core_blob_kinds::SESSION),
        (CORE_NAMESPACE, core_collections::EXTENSIONS) => Some(core_blob_kinds::PACKAGE),
        (CORE_NAMESPACE, core_collections::SCRIPT_PACKS) => Some(core_blob_kinds::SCRIPT_PACK),
        _ => None,
    }
}

/// Resolve the owning record collection for a streaming blob `(namespace, kind)` when the
/// blob kind is a known `core` attachment (`session` -> `profiles`, `package` -> `extensions`,
/// `script_pack` -> `script_packs`).
pub fn blob_owner_collection(namespace: &str, kind: &str) -> Option<&'static str> {
    match (namespace, kind) {
        (CORE_NAMESPACE, core_blob_kinds::SESSION) => Some(core_collections::PROFILES),
        (CORE_NAMESPACE, core_blob_kinds::PACKAGE) => Some(core_collections::EXTENSIONS),
        (CORE_NAMESPACE, core_blob_kinds::SCRIPT_PACK) => Some(core_collections::SCRIPT_PACKS),
        _ => None,
    }
}

// ---- Identifier validation ----

fn is_slug_body(s: &str, max_len: usize) -> bool {
    let len = s.len();
    if len == 0 || len > max_len {
        return false;
    }
    let bytes = s.as_bytes();
    if !bytes[0].is_ascii_lowercase() && !bytes[0].is_ascii_digit() {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(*b, b'.' | b'_' | b'-'))
}

/// Validate a sync namespace: `"core"`, `"sync"`, or `"plugin:<plugin_id>"`.
pub fn is_valid_namespace(ns: &str) -> bool {
    if ns == CORE_NAMESPACE || ns == SYNC_NAMESPACE {
        return true;
    }
    match ns.strip_prefix(PLUGIN_NAMESPACE_PREFIX) {
        Some(plugin_id) => is_slug_body(plugin_id, 120) && !plugin_id.contains(".."),
        None => false,
    }
}

/// Build the namespace string for a Raccoon plugin ID (`plugin:<plugin_id>`).
pub fn plugin_namespace(plugin_id: &str) -> Option<String> {
    let ns = format!("{PLUGIN_NAMESPACE_PREFIX}{plugin_id}");
    is_valid_namespace(&ns).then_some(ns)
}

/// Extract `<plugin_id>` when `ns` is a valid `plugin:<plugin_id>` namespace.
pub fn plugin_id_from_namespace(ns: &str) -> Option<&str> {
    let plugin_id = ns.strip_prefix(PLUGIN_NAMESPACE_PREFIX)?;
    (is_slug_body(plugin_id, 120) && !plugin_id.contains("..")).then_some(plugin_id)
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedSemver<'a> {
    major: u64,
    minor: u64,
    patch: u64,
    pre: Option<&'a str>,
}

fn parse_num_part(s: &str) -> Option<u64> {
    if s.is_empty() || (s.len() > 1 && s.starts_with('0')) || !s.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    s.parse::<u64>().ok()
}

fn valid_dot_idents(s: &str, forbid_leading_zero_numeric: bool) -> bool {
    if s.is_empty() {
        return false;
    }
    for part in s.split('.') {
        if part.is_empty() || !part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
            return false;
        }
        if forbid_leading_zero_numeric
            && part.len() > 1
            && part.starts_with('0')
            && part.bytes().all(|b| b.is_ascii_digit())
        {
            return false;
        }
    }
    true
}

fn parse_semver(raw: &str) -> Option<ParsedSemver<'_>> {
    if raw.is_empty() || raw.len() > 64 {
        return None;
    }
    let (without_build, build) = match raw.split_once('+') {
        Some((head, b)) => (head, Some(b)),
        None => (raw, None),
    };
    if build.is_some_and(|b| !valid_dot_idents(b, false)) {
        return None;
    }
    let (core, pre) = match without_build.split_once('-') {
        Some((head, p)) => (head, Some(p)),
        None => (without_build, None),
    };
    if pre.is_some_and(|p| !valid_dot_idents(p, true)) {
        return None;
    }
    let mut nums = core.split('.');
    let major = parse_num_part(nums.next()?)?;
    let minor = parse_num_part(nums.next()?)?;
    let patch = parse_num_part(nums.next()?)?;
    if nums.next().is_some() {
        return None;
    }
    Some(ParsedSemver {
        major,
        minor,
        patch,
        pre,
    })
}

/// Validate a Semantic Version 2.0 string (`MAJOR.MINOR.PATCH[-pre][+build]`, max 64 chars).
pub fn is_valid_plugin_version(version: &str) -> bool {
    parse_semver(version).is_some()
}

/// Compare two valid SemVer 2.0 plugin versions according to SemVer precedence rules.
pub fn compare_plugin_versions(a: &str, b: &str) -> Option<Ordering> {
    let va = parse_semver(a)?;
    let vb = parse_semver(b)?;
    match (va.major, va.minor, va.patch).cmp(&(vb.major, vb.minor, vb.patch)) {
        Ordering::Equal => {}
        ord => return Some(ord),
    }
    match (va.pre, vb.pre) {
        (None, None) => Some(Ordering::Equal),
        // Normal release has higher precedence than a pre-release.
        (None, Some(_)) => Some(Ordering::Greater),
        (Some(_), None) => Some(Ordering::Less),
        (Some(pa), Some(pb)) => {
            let mut ia = pa.split('.');
            let mut ib = pb.split('.');
            loop {
                match (ia.next(), ib.next()) {
                    (None, None) => return Some(Ordering::Equal),
                    (None, Some(_)) => return Some(Ordering::Less),
                    (Some(_), None) => return Some(Ordering::Greater),
                    (Some(sa), Some(sb)) => {
                        let na = sa.bytes().all(|x| x.is_ascii_digit());
                        let nb = sb.bytes().all(|x| x.is_ascii_digit());
                        let ord = match (na, nb) {
                            (true, true) => sa.len().cmp(&sb.len()).then_with(|| sa.cmp(sb)),
                            // Numeric identifiers always have lower precedence than non-numeric.
                            (true, false) => Ordering::Less,
                            (false, true) => Ordering::Greater,
                            (false, false) => sa.cmp(sb),
                        };
                        if ord != Ordering::Equal {
                            return Some(ord);
                        }
                    }
                }
            }
        }
    }
}

/// Space-level minimum version & schema lock for a `plugin:<plugin_id>` namespace.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PluginRequirement {
    pub plugin_id: String,
    pub min_plugin_version: String,
    pub min_schema_version: u32,
    pub updated_at: u64,
    pub updated_by: String,
}

impl PluginRequirement {
    pub fn problem(&self) -> Option<&'static str> {
        if plugin_namespace(&self.plugin_id).is_none() {
            Some("invalid plugin_id in plugin requirement")
        } else if !is_valid_plugin_version(&self.min_plugin_version) {
            Some("min_plugin_version must be a valid SemVer string")
        } else if self.min_schema_version == 0 {
            Some("min_schema_version must be >= 1")
        } else {
            None
        }
    }
}

/// Validate a collection or blob-kind slug (`[a-z0-9][a-z0-9._-]{0,63}`, no `..`).
pub fn is_valid_collection(col: &str) -> bool {
    is_slug_body(col, 64) && !col.contains("..")
}

/// Validate a record or blob ID: 1..=128 characters, no path separators, URL delimiters,
/// control characters, or dot-segments.
pub fn is_valid_record_id(id: &str) -> bool {
    if matches!(id, "" | "." | "..") {
        return false;
    }
    let count = id.chars().count();
    (1..=128).contains(&count)
        && !id
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\' | '#' | '?' | '\0'))
}

/// Validate a 64-character lowercase hexadecimal SHA-256 digest.
pub fn is_valid_sha256_hex(digest: &str) -> bool {
    digest.len() == 64
        && digest
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

// ---- Hierarchical RBAC model ----

/// Operations governed by team permissions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    /// Discover the item in listings, changefeeds, and summaries.
    See,
    /// Open the sealed payload of a record or attachment (for non-profile collections,
    /// or reading profile configuration without starting it).
    Read,
    /// Acquire an exclusive lease to run a Profile or exclusive workflow.
    Start,
    /// Modify an existing record or mutable blob.
    Edit,
    /// Create new records or blobs inside the target scope.
    Create,
    /// Soft-delete into Team Trash, restore from Trash, or permanently purge.
    Delete,
    /// Read or upload portable browser session state (cookies, IndexedDB, localStorage, OPFS).
    Session,
    /// Move or copy a team record out into a member's `/me` personal space.
    TakeOut,
}

impl Action {
    pub const ALL: [Action; 8] = [
        Action::See,
        Action::Read,
        Action::Start,
        Action::Edit,
        Action::Create,
        Action::Delete,
        Action::Session,
        Action::TakeOut,
    ];

    /// Container-scoped actions cannot be granted on a single `Scope::Record`.
    pub fn is_container_level(self) -> bool {
        matches!(self, Action::Create)
    }
}

/// Hierarchical scope of a permission [`Grant`].
///
/// When multiple grants match a [`Target`], the narrowest scope (highest [`Scope::specificity`])
/// wins; when two grants of equal specificity disagree, explicit refusal (`allow: false`) wins.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Scope {
    /// Entire team space across core and all plugins (specificity 0).
    Team,
    /// One namespace, e.g. `"core"` or `"plugin:studio.account-pool"` (specificity 1).
    Namespace { namespace: String },
    /// One collection within a namespace, e.g. `"plugin:studio.products"` / `"products"` (specificity 2).
    Collection {
        namespace: String,
        collection: String,
    },
    /// One Raccoon `connectionId` workspace across its profiles/folders/tags/templates (specificity 3).
    Workspace { id: String },
    /// One Raccoon Folder UUID inside a specific Workspace (specificity 4).
    Folder {
        workspace_id: String,
        folder_id: String,
    },
    /// One exact record by `(namespace, collection, id)` (specificity 5).
    Record {
        namespace: String,
        collection: String,
        id: String,
    },
}

impl Scope {
    pub fn specificity(&self) -> u8 {
        match self {
            Scope::Team => 0,
            Scope::Namespace { .. } => 1,
            Scope::Collection { .. } => 2,
            Scope::Workspace { .. } => 3,
            Scope::Folder { .. } => 4,
            Scope::Record { .. } => 5,
        }
    }

    /// Return a validation error message if any identifier in this scope is malformed.
    pub fn problem(&self) -> Option<&'static str> {
        match self {
            Scope::Team => None,
            Scope::Namespace { namespace } => {
                (!is_valid_namespace(namespace)).then_some("invalid namespace in grant scope")
            }
            Scope::Collection {
                namespace,
                collection,
            } => {
                if !is_valid_namespace(namespace) {
                    Some("invalid namespace in grant scope")
                } else if !is_valid_collection(collection) {
                    Some("invalid collection in grant scope")
                } else {
                    None
                }
            }
            Scope::Workspace { id } => {
                (!is_valid_record_id(id)).then_some("invalid workspace id in grant scope")
            }
            Scope::Folder {
                workspace_id,
                folder_id,
            } => {
                if !is_valid_record_id(workspace_id) {
                    Some("invalid workspace id in folder scope")
                } else if !is_valid_record_id(folder_id) {
                    Some("invalid folder id in folder scope")
                } else {
                    None
                }
            }
            Scope::Record {
                namespace,
                collection,
                id,
            } => {
                if !is_valid_namespace(namespace) {
                    Some("invalid namespace in record scope")
                } else if !is_valid_collection(collection) {
                    Some("invalid collection in record scope")
                } else if !is_valid_record_id(id) {
                    Some("invalid record id in record scope")
                } else {
                    None
                }
            }
        }
    }
}

/// One row of a member's permission table.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Grant {
    pub scope: Scope,
    pub action: Action,
    pub allow: bool,
}

impl Grant {
    pub fn problem(&self) -> Option<&'static str> {
        self.scope.problem()
    }
}

/// Authorization outcome with the winning [`Scope`] for transparent client diagnostics.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    Allowed { by: Scope },
    Refused { by: Scope },
    NoRule,
}

impl Decision {
    pub fn is_allowed(&self) -> bool {
        matches!(self, Decision::Allowed { .. })
    }
}

/// Context of the resource being evaluated against [`decide`].
#[derive(Debug, Clone, Default)]
pub struct Target<'a> {
    pub namespace: Option<&'a str>,
    pub collection: Option<&'a str>,
    pub record_id: Option<&'a str>,
    pub workspace_id: Option<&'a str>,
    pub folder_id: Option<&'a str>,
}

impl<'a> Target<'a> {
    pub fn team() -> Self {
        Self::default()
    }

    pub fn namespace(namespace: &'a str) -> Self {
        Target {
            namespace: Some(namespace),
            ..Self::default()
        }
    }

    pub fn collection(namespace: &'a str, collection: &'a str) -> Self {
        Target {
            namespace: Some(namespace),
            collection: Some(collection),
            ..Self::default()
        }
    }

    pub fn container(
        namespace: &'a str,
        collection: &'a str,
        workspace_id: Option<&'a str>,
        folder_id: Option<&'a str>,
    ) -> Self {
        Target {
            namespace: Some(namespace),
            collection: Some(collection),
            record_id: None,
            workspace_id: workspace_id.filter(|s| !s.is_empty()),
            folder_id: folder_id.filter(|s| !s.is_empty()),
        }
    }

    pub fn record(
        namespace: &'a str,
        collection: &'a str,
        record_id: &'a str,
        workspace_id: Option<&'a str>,
        folder_id: Option<&'a str>,
    ) -> Self {
        Target {
            namespace: Some(namespace),
            collection: Some(collection),
            record_id: Some(record_id),
            workspace_id: workspace_id.filter(|s| !s.is_empty()),
            folder_id: folder_id.filter(|s| !s.is_empty()),
        }
    }
}

/// Evaluate `action` on `target` against `grants`.
///
/// Narrower scopes override wider scopes; at the same specificity, a refusal (`allow: false`)
/// overrides an allowance (`allow: true`); no matching grant resolves to [`Decision::NoRule`].
pub fn decide(grants: &[Grant], action: Action, target: &Target<'_>) -> Decision {
    let mut best: Option<&Grant> = None;
    for g in grants.iter().filter(|g| g.action == action) {
        if action.is_container_level() && matches!(g.scope, Scope::Record { .. }) {
            continue;
        }
        let matches = match &g.scope {
            Scope::Team => true,
            Scope::Namespace { namespace } => target.namespace == Some(namespace.as_str()),
            Scope::Collection {
                namespace,
                collection,
            } => {
                target.namespace == Some(namespace.as_str())
                    && target.collection == Some(collection.as_str())
            }
            Scope::Workspace { id } => target.workspace_id == Some(id.as_str()),
            Scope::Folder {
                workspace_id,
                folder_id,
            } => {
                target.workspace_id == Some(workspace_id.as_str())
                    && target.folder_id == Some(folder_id.as_str())
            }
            Scope::Record {
                namespace,
                collection,
                id,
            } => {
                target.namespace == Some(namespace.as_str())
                    && target.collection == Some(collection.as_str())
                    && target.record_id == Some(id.as_str())
            }
        };
        if !matches {
            continue;
        }
        let better = match best {
            None => true,
            Some(prev) => {
                let (new_w, old_w) = (g.scope.specificity(), prev.scope.specificity());
                new_w > old_w || (new_w == old_w && !g.allow && prev.allow)
            }
        };
        if better {
            best = Some(g);
        }
    }
    match best {
        None => Decision::NoRule,
        Some(g) if g.allow => Decision::Allowed {
            by: g.scope.clone(),
        },
        Some(g) => Decision::Refused {
            by: g.scope.clone(),
        },
    }
}

/// Full administrative grants over the entire team space.
pub fn admin_grants() -> Vec<Grant> {
    Action::ALL
        .iter()
        .map(|&action| Grant {
            scope: Scope::Team,
            action,
            allow: true,
        })
        .collect()
}

/// Sort grants into a deterministic canonical order so two rule sets compare identically.
pub fn sort_grants(rules: &mut [Grant]) {
    rules.sort_by(grant_order);
}

fn grant_sort_key(g: &Grant) -> (u8, &str, &str, &str, Option<usize>, bool) {
    let (s0, s1, s2, s3) = match &g.scope {
        Scope::Team => (0u8, "", "", ""),
        Scope::Namespace { namespace } => (1, namespace.as_str(), "", ""),
        Scope::Collection {
            namespace,
            collection,
        } => (2, namespace.as_str(), collection.as_str(), ""),
        Scope::Workspace { id } => (3, id.as_str(), "", ""),
        Scope::Folder {
            workspace_id,
            folder_id,
        } => (4, workspace_id.as_str(), folder_id.as_str(), ""),
        Scope::Record {
            namespace,
            collection,
            id,
        } => (5, namespace.as_str(), collection.as_str(), id.as_str()),
    };
    let act = Action::ALL.iter().position(|x| *x == g.action);
    (s0, s1, s2, s3, act, g.allow)
}

fn grant_order(a: &Grant, b: &Grant) -> Ordering {
    grant_sort_key(a).cmp(&grant_sort_key(b))
}

// ---- Universal Record Envelope / Summary ----

/// How a record's opaque `data` payload is protected before reaching the server's `Vault`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum EncryptionMode {
    /// Encrypted at rest by the server's `server.key` AES-256-GCM vault (default).
    #[default]
    ServerVault,
    /// Pre-sealed on the client (e.g. Raccoon `ProfileVault` PBKDF2 + AES-256-GCM or E2EE key)
    /// and additionally sealed at rest by the server's `server.key`.
    ClientSealed {
        scheme: String,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        key_hint: String,
    },
}

impl EncryptionMode {
    /// Returns `true` for per-item personal password locks (such as `ProfileVault`) that belong
    /// exclusively to a single machine/owner and must be unlocked before sharing into a team space.
    pub fn is_personal_only(&self) -> bool {
        match self {
            EncryptionMode::ServerVault => false,
            EncryptionMode::ClientSealed { scheme, .. } => {
                let normalized = scheme.trim().to_ascii_lowercase();
                normalized.starts_with("profile-vault")
                    || normalized.starts_with("profile_vault")
                    || normalized.starts_with("raccoon-profile-vault")
                    || normalized.starts_with("personal-vault")
            }
        }
    }
}

/// Typed reference from one synchronized record to another record in the same space
/// (e.g. a Profile referencing a global Proxy, or an Account Pool item referencing a Profile UUID).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EntityLink {
    pub namespace: String,
    pub collection: String,
    pub id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub role: String,
}

/// Reference from a synchronized record to a binary blob stored in the server's chunk engine
/// (`kind = "cas"` for content-addressed SHA-256 attachments, or a named blob stream such as `"package"`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlobLink {
    pub kind: String,
    pub id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub sha256: String,
    #[serde(default)]
    pub size: u64,
}

/// Non-secret metadata envelope stored alongside a record's opaque `data` payload.
///
/// Sealed at rest with `server.key`, returned in list/changefeed responses so clients can
/// filter by Workspace (`connectionId`), Folder UUID, Provider, tags, content digest, and
/// dependency links without downloading every record's full payload.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct RecordSummary {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folder_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub color: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub notes: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
    pub schema_version: u32,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub plugin_version: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub content_hash: String,
    pub encryption: EncryptionMode,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub refs: Vec<EntityLink>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub blobs: Vec<BlobLink>,
}

impl Default for RecordSummary {
    fn default() -> Self {
        RecordSummary {
            workspace_id: None,
            folder_id: None,
            provider_id: None,
            parent_id: None,
            color: String::new(),
            notes: String::new(),
            tags: Vec::new(),
            schema_version: 1,
            plugin_version: String::new(),
            content_hash: String::new(),
            encryption: EncryptionMode::ServerVault,
            refs: Vec::new(),
            blobs: Vec::new(),
        }
    }
}

impl RecordSummary {
    pub const MAX_NOTES: usize = 2000;
    pub const MAX_TAGS: usize = 64;
    pub const MAX_TAG_LEN: usize = 64;
    pub const MAX_COLOR_LEN: usize = 32;
    pub const MAX_HASH_LEN: usize = 128;
    pub const MAX_REFS: usize = 128;
    pub const MAX_BLOBS: usize = 128;
    pub const MAX_ROLE_LEN: usize = 64;

    /// Validate all fields and character/collection bounds.
    pub fn problem(&self) -> Option<&'static str> {
        let too_long = |s: &str, max: usize| s.chars().count() > max;
        if self
            .workspace_id
            .as_deref()
            .is_some_and(|w| !w.is_empty() && !is_valid_record_id(w))
        {
            return Some("invalid workspace_id in summary");
        }
        if self
            .folder_id
            .as_deref()
            .is_some_and(|f| !f.is_empty() && !is_valid_record_id(f))
        {
            return Some("invalid folder_id in summary");
        }
        if self
            .provider_id
            .as_deref()
            .is_some_and(|p| !p.is_empty() && !is_valid_collection(p))
        {
            return Some("invalid provider_id in summary");
        }
        if self
            .parent_id
            .as_deref()
            .is_some_and(|p| !p.is_empty() && !is_valid_record_id(p))
        {
            return Some("invalid parent_id in summary");
        }
        if too_long(&self.color, Self::MAX_COLOR_LEN) {
            return Some("color exceeds 32 characters");
        }
        if too_long(&self.notes, Self::MAX_NOTES) {
            return Some("notes exceed 2000 characters");
        }
        if self.tags.len() > Self::MAX_TAGS {
            return Some("at most 64 tags allowed");
        }
        if self
            .tags
            .iter()
            .any(|t| t.is_empty() || too_long(t, Self::MAX_TAG_LEN))
        {
            return Some("tag must be 1 to 64 characters");
        }
        if self.schema_version == 0 {
            return Some("schema_version must be >= 1");
        }
        if !self.plugin_version.is_empty() && !is_valid_plugin_version(&self.plugin_version) {
            return Some("plugin_version must be a valid SemVer string");
        }
        if too_long(&self.content_hash, Self::MAX_HASH_LEN) {
            return Some("content_hash exceeds 128 characters");
        }
        if let EncryptionMode::ClientSealed { scheme, key_hint } = &self.encryption
            && (scheme.trim().is_empty() || too_long(scheme, 64) || too_long(key_hint, 128))
        {
            return Some("invalid client_sealed encryption metadata");
        }
        if self.refs.len() > Self::MAX_REFS {
            return Some("at most 128 entity refs allowed");
        }
        for r in &self.refs {
            if !is_valid_namespace(&r.namespace)
                || !is_valid_collection(&r.collection)
                || !is_valid_record_id(&r.id)
                || too_long(&r.role, Self::MAX_ROLE_LEN)
            {
                return Some("invalid entity ref in summary");
            }
        }
        if self.blobs.len() > Self::MAX_BLOBS {
            return Some("at most 128 blob links allowed");
        }
        for b in &self.blobs {
            if !is_valid_collection(&b.kind) || !is_valid_record_id(&b.id) {
                return Some("invalid blob link kind or id in summary");
            }
            if !b.sha256.is_empty() && !is_valid_sha256_hex(&b.sha256) {
                return Some("blob link sha256 must be 64 lowercase hex characters");
            }
            if b.kind == "cas" && !is_valid_sha256_hex(&b.id) {
                return Some("cas blob link id must be its 64-char sha256 hex digest");
            }
        }
        None
    }

    pub fn normalized_workspace(&self) -> Option<&str> {
        self.workspace_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
    }

    pub fn normalized_folder(&self) -> Option<&str> {
        self.folder_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn allow(scope: Scope, action: Action) -> Grant {
        Grant {
            scope,
            action,
            allow: true,
        }
    }

    fn refuse(scope: Scope, action: Action) -> Grant {
        Grant {
            scope,
            action,
            allow: false,
        }
    }

    #[test]
    fn namespace_and_identifier_rules_accept_core_and_plugins_and_reject_traversal() {
        assert!(is_valid_namespace("core"));
        assert!(is_valid_namespace("sync"));
        assert!(is_valid_namespace("plugin:studio.account-pool"));
        assert!(is_valid_namespace("plugin:studio.vinted-helper"));
        assert!(!is_valid_namespace("plugin:"));
        assert!(!is_valid_namespace("plugin:../secret"));
        assert!(!is_valid_namespace("plugin:UpperCase"));
        assert!(!is_valid_namespace("other"));

        assert!(is_valid_collection("profiles"));
        assert!(is_valid_collection("account_items-v2.1"));
        assert!(!is_valid_collection(""));
        assert!(!is_valid_collection("a..b"));

        assert!(is_valid_record_id("550e8400-e29b-41d4-a716-446655440000"));
        assert!(!is_valid_record_id(""));
        assert!(!is_valid_record_id(".."));
        assert!(!is_valid_record_id("a/b"));
        assert!(!is_valid_record_id("a?b"));
    }

    #[test]
    fn specificity_hierarchy_resolves_team_namespace_collection_workspace_folder_record() {
        let grants = vec![
            allow(Scope::Team, Action::See),
            allow(
                Scope::Namespace {
                    namespace: "plugin:studio.account-pool".into(),
                },
                Action::Read,
            ),
            refuse(
                Scope::Collection {
                    namespace: "plugin:studio.account-pool".into(),
                    collection: "accounts".into(),
                },
                Action::Read,
            ),
            allow(
                Scope::Workspace {
                    id: "builtin-shardbrowser".into(),
                },
                Action::Start,
            ),
            refuse(
                Scope::Folder {
                    workspace_id: "builtin-shardbrowser".into(),
                    folder_id: "folder-vip".into(),
                },
                Action::Start,
            ),
            allow(
                Scope::Record {
                    namespace: "core".into(),
                    collection: "profiles".into(),
                    id: "prof-override".into(),
                },
                Action::Start,
            ),
        ];

        // Plugin collection refusal overrides plugin namespace allowance.
        let platforms = Target::record(
            "plugin:studio.account-pool",
            "platforms",
            "plat-1",
            None,
            None,
        );
        let accounts = Target::record(
            "plugin:studio.account-pool",
            "accounts",
            "acc-1",
            None,
            None,
        );
        assert!(decide(&grants, Action::Read, &platforms).is_allowed());
        assert!(!decide(&grants, Action::Read, &accounts).is_allowed());

        // Workspace allows Start, Folder denies Start, specific Record overrides Folder denial!
        let normal_prof = Target::record(
            "core",
            "profiles",
            "prof-1",
            Some("builtin-shardbrowser"),
            Some("folder-general"),
        );
        let vip_prof = Target::record(
            "core",
            "profiles",
            "prof-2",
            Some("builtin-shardbrowser"),
            Some("folder-vip"),
        );
        let override_prof = Target::record(
            "core",
            "profiles",
            "prof-override",
            Some("builtin-shardbrowser"),
            Some("folder-vip"),
        );
        assert!(decide(&grants, Action::Start, &normal_prof).is_allowed());
        assert!(!decide(&grants, Action::Start, &vip_prof).is_allowed());
        assert!(decide(&grants, Action::Start, &override_prof).is_allowed());
    }

    #[test]
    fn equal_specificity_refusal_beats_allowance_regardless_of_order() {
        let ws = Scope::Workspace {
            id: "conn-bit-1".into(),
        };
        let target = Target::record("core", "profiles", "p1", Some("conn-bit-1"), None);
        let g1 = vec![
            allow(ws.clone(), Action::Edit),
            refuse(ws.clone(), Action::Edit),
        ];
        let g2 = vec![
            refuse(ws.clone(), Action::Edit),
            allow(ws.clone(), Action::Edit),
        ];
        assert_eq!(
            decide(&g1, Action::Edit, &target),
            Decision::Refused { by: ws.clone() }
        );
        assert_eq!(
            decide(&g2, Action::Edit, &target),
            Decision::Refused { by: ws }
        );
    }

    #[test]
    fn create_action_ignores_record_level_grant() {
        let g = vec![allow(
            Scope::Record {
                namespace: "core".into(),
                collection: "profiles".into(),
                id: "p1".into(),
            },
            Action::Create,
        )];
        assert_eq!(
            decide(&g, Action::Create, &Target::team()),
            Decision::NoRule
        );
        assert_eq!(
            decide(
                &g,
                Action::Create,
                &Target::record("core", "profiles", "p1", None, None)
            ),
            Decision::NoRule
        );
    }

    #[test]
    fn summary_validates_bounds_and_links() {
        let valid = RecordSummary {
            workspace_id: Some("builtin-shardbrowser".into()),
            folder_id: Some("f47ac10b-58cc-4372-a567-0e02b2c3d479".into()),
            provider_id: Some("shardbrowser".into()),
            color: "blue".into(),
            notes: "多语言备注测试".into(),
            tags: vec!["tag-1".into()],
            schema_version: 2,
            content_hash: "a1b2c3d4".into(),
            encryption: EncryptionMode::ClientSealed {
                scheme: "profile-vault-v1".into(),
                key_hint: "pbkdf2-sha256".into(),
            },
            refs: vec![EntityLink {
                namespace: "core".into(),
                collection: "proxies".into(),
                id: "proxy-1".into(),
                role: "proxy".into(),
            }],
            blobs: vec![BlobLink {
                kind: "cas".into(),
                id: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855".into(),
                sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855".into(),
                size: 0,
            }],
            ..RecordSummary::default()
        };
        assert_eq!(valid.problem(), None);

        let bad_cas = RecordSummary {
            blobs: vec![BlobLink {
                kind: "cas".into(),
                id: "not-a-sha256".into(),
                sha256: String::new(),
                size: 10,
            }],
            ..RecordSummary::default()
        };
        assert!(bad_cas.problem().is_some());
    }

    #[test]
    fn semver_validation_comparison_and_personal_vault_classification_work() {
        assert_eq!(
            plugin_id_from_namespace("plugin:studio.account-pool"),
            Some("studio.account-pool")
        );
        assert_eq!(plugin_id_from_namespace("core"), None);
        assert_eq!(plugin_id_from_namespace("plugin:../bad"), None);

        assert!(is_valid_plugin_version("0.2.23"));
        assert!(is_valid_plugin_version("1.4.0-beta.2+20261202"));
        assert!(!is_valid_plugin_version("1.2"));
        assert!(!is_valid_plugin_version("01.2.0"));
        assert!(!is_valid_plugin_version("v1.2.0"));

        assert_eq!(
            compare_plugin_versions("1.2.0-alpha.1", "1.2.0-alpha.2"),
            Some(Ordering::Less)
        );
        assert_eq!(
            compare_plugin_versions("1.2.0-rc.1", "1.2.0"),
            Some(Ordering::Less)
        );
        assert_eq!(
            compare_plugin_versions("1.2.0+build1", "1.2.0+build2"),
            Some(Ordering::Equal)
        );
        assert_eq!(
            compare_plugin_versions("1.10.0", "1.2.9"),
            Some(Ordering::Greater)
        );

        assert!(
            EncryptionMode::ClientSealed {
                scheme: "profile-vault-v1".into(),
                key_hint: String::new(),
            }
            .is_personal_only()
        );
        assert!(
            !EncryptionMode::ClientSealed {
                scheme: "team-vault-v1".into(),
                key_hint: String::new(),
            }
            .is_personal_only()
        );
        assert!(!EncryptionMode::ServerVault.is_personal_only());
    }

    #[test]
    fn core_collection_and_blob_kind_mappings_round_trip() {
        for (col, kind) in [
            (core_collections::PROFILES, core_blob_kinds::SESSION),
            (core_collections::EXTENSIONS, core_blob_kinds::PACKAGE),
            (core_collections::SCRIPT_PACKS, core_blob_kinds::SCRIPT_PACK),
        ] {
            assert!(is_valid_collection(col));
            assert!(is_valid_collection(kind));
            assert_eq!(primary_blob_kind(CORE_NAMESPACE, col), Some(kind));
            assert_eq!(blob_owner_collection(CORE_NAMESPACE, kind), Some(col));
        }
        assert!(is_valid_collection(core_collections::FINGERPRINTS));
        assert_eq!(
            primary_blob_kind(CORE_NAMESPACE, core_collections::FINGERPRINTS),
            None
        );
        assert_eq!(
            blob_owner_collection("plugin:studio.products", core_blob_kinds::PACKAGE),
            None
        );
    }
}
