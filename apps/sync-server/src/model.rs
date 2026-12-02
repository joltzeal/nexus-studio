//! Server-side domain records, leases, changefeed entries, and trash projections.

use serde::{Deserialize, Serialize};

pub use raccoon_sync_model::*;

/// A team/sync member registered on the server.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Member {
    pub id: String,
    pub name: String,
    pub active: bool,
    pub created_at: u64,
    pub epoch: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_seen_at: Option<u64>,
}

/// Active exclusive lease on `(space, namespace, collection, id)`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Lease {
    pub member_id: String,
    pub device_id: String,
    pub device_name: String,
    pub acquired_at: u64,
    pub expires_at: u64,
}

/// Metadata of a stored chunked blob (`session`, `package`, `cas`, or plugin stream).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlobMeta {
    pub kind: String,
    pub id: String,
    pub rev: u64,
    pub size: u64,
    pub sha256: String,
    pub seq: u64,
    pub updated_at: u64,
    pub updated_by: String,
}

/// Core addressing and revision metadata of a synchronized record.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecordMeta {
    pub namespace: String,
    pub collection: String,
    pub id: String,
    pub name: String,
    pub revision: u64,
    pub seq: u64,
    pub created_at: u64,
    pub updated_at: u64,
    pub updated_by: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_device: Option<String>,
}

/// A record as returned in collection listings: metadata, summary envelope, live lease,
/// and optional primary stream blob (`session` for `core/profiles`, `package` for `core/extensions`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ListedRecord {
    #[serde(flatten)]
    pub meta: RecordMeta,
    pub summary: RecordSummary,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub open_on: Option<Lease>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub primary_blob: Option<BlobMeta>,
}

/// Incremental changefeed operation type.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChangeOp {
    Upsert,
    Delete,
    Blob,
}

/// One entry in `GET /me/changes?since=<seq>` or `GET /changes?since=<seq>`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChangeEntry {
    pub seq: u64,
    pub namespace: String,
    pub collection: String,
    pub id: String,
    pub op: ChangeOp,
    pub revision: u64,
    pub updated_at: u64,
    pub updated_by: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<RecordSummary>,
}

/// Per-(namespace, collection) inventory summary for diagnostics and sync status UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NamespaceStat {
    pub namespace: String,
    pub collection: String,
    pub live_records: u64,
    pub latest_seq: u64,
}

/// Soft-deleted team record waiting in Team Trash.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrashEntry {
    pub namespace: String,
    pub collection: String,
    pub id: String,
    pub name: String,
    pub revision: u64,
    pub updated_at: u64,
    pub updated_by: String,
    pub deleted_at: u64,
    pub deleted_by: String,
    pub summary: RecordSummary,
}
