use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HeadingInfo {
    pub level: u8,
    pub text: String,
    pub line: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteMeta {
    pub path: String,
    pub title: String,
    pub folder: String,
    pub tags: Vec<String>,
    pub aliases: Vec<String>,
    pub links: Vec<String>,
    pub headings: Vec<HeadingInfo>,
    pub tasks_total: usize,
    pub tasks_done: usize,
    pub word_count: usize,
    pub properties: serde_json::Map<String, serde_json::Value>,
    pub hash: String,
    pub updated_at: i64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BacklinkInfo {
    pub source_path: String,
    pub source_title: String,
    pub snippet: String,
    pub line: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OutgoingLinkInfo {
    pub target: String,
    pub resolved_path: Option<String>,
    pub exists: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteDocument {
    pub meta: NoteMeta,
    pub content: String,
    pub backlinks: Vec<BacklinkInfo>,
    pub outgoing_links: Vec<OutgoingLinkInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TreeNode {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub children: Vec<TreeNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchHit {
    pub path: String,
    pub title: String,
    pub tags: Vec<String>,
    pub snippet: String,
    pub score: u32,
    pub match_line: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphNode {
    pub id: String,
    pub label: String,
    pub kind: String,
    pub path: Option<String>,
    pub degree: usize,
    pub group: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphEdge {
    pub source: String,
    pub target: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphData {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SaveNoteRequest {
    pub path: String,
    pub content: String,
    #[serde(default)]
    pub base_hash: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RenameNoteRequest {
    pub from: String,
    pub to: String,
    #[serde(default = "default_true")]
    pub update_links: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateFolderRequest {
    pub path: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SyncNoteChange {
    pub path: String,
    pub content: Option<String>,
    #[serde(default)]
    pub deleted: bool,
    #[serde(default)]
    pub base_hash: Option<String>,
    #[serde(default)]
    #[allow(dead_code)]
    pub client_updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SyncBatchRequest {
    pub changes: Vec<SyncNoteChange>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SyncConflictInfo {
    pub original_path: String,
    pub conflict_path: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SyncBatchResponse {
    pub applied: Vec<String>,
    pub deleted: Vec<String>,
    pub conflicts: Vec<SyncConflictInfo>,
    pub notes: Vec<NoteDocument>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteVersionInfo {
    pub id: String,
    pub created_at: i64,
    pub size: usize,
    pub preview: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrashItem {
    pub id: String,
    pub original_path: String,
    pub title: String,
    pub deleted_at: i64,
    pub preview: String,
    #[serde(default)]
    pub content: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RestoreHistoryRequest {
    pub path: String,
    pub version_id: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TrashIdRequest {
    pub id: String,
}
