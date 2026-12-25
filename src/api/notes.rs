use crate::error::{AppError, AppResult};
use crate::models::note::{
    CreateFolderRequest, GraphData, NoteDocument, NoteMeta, NoteVersionInfo, RenameNoteRequest,
    RestoreHistoryRequest, SaveNoteRequest, SearchHit, SyncBatchRequest, SyncBatchResponse,
    TrashIdRequest, TrashItem, TreeNode,
};
use crate::state::AppState;
use crate::vault::watcher::VaultEvent;
use axum::{
    extract::{Multipart, Path, Query, State},
    http::header,
    response::IntoResponse,
    Json,
};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
pub struct PathQuery {
    pub path: String,
}

#[derive(Deserialize)]
pub struct SearchQuery {
    #[serde(default)]
    pub q: String,
    #[serde(default)]
    pub tag: Option<String>,
}

#[derive(Deserialize)]
pub struct GraphQuery {
    #[serde(default = "default_true")]
    pub tags: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Deserialize, Default)]
pub struct DailyQuery {
    #[serde(default)]
    pub date: Option<String>,
}

#[derive(Serialize)]
pub struct TagCount {
    pub tag: String,
    pub count: usize,
}

pub async fn get_tree(State(state): State<AppState>) -> AppResult<Json<TreeNode>> {
    Ok(Json(state.vault.get_tree().await))
}

pub async fn list_notes(State(state): State<AppState>) -> AppResult<Json<Vec<NoteMeta>>> {
    Ok(Json(state.vault.list_notes_meta().await))
}

pub async fn list_all_notes_full(
    State(state): State<AppState>,
) -> AppResult<Json<Vec<NoteDocument>>> {
    Ok(Json(state.vault.list_all_notes_full().await))
}

pub async fn get_note(
    State(state): State<AppState>,
    Query(q): Query<PathQuery>,
) -> AppResult<Json<NoteDocument>> {
    let doc = state.vault.get_note(&q.path).await?;
    Ok(Json(doc))
}

pub async fn save_note(
    State(state): State<AppState>,
    Json(req): Json<SaveNoteRequest>,
) -> AppResult<Json<NoteDocument>> {
    let doc = state
        .vault
        .save_note(&req.path, &req.content, req.base_hash.as_deref())
        .await?;
    let _ = state.events_tx.send(VaultEvent::NotesChanged);
    Ok(Json(doc))
}

pub async fn delete_note(
    State(state): State<AppState>,
    Query(q): Query<PathQuery>,
) -> AppResult<Json<serde_json::Value>> {
    state.vault.delete_note(&q.path).await?;
    let _ = state.events_tx.send(VaultEvent::NotesChanged);
    Ok(Json(serde_json::json!({ "deleted": q.path })))
}

pub async fn rename_note(
    State(state): State<AppState>,
    Json(req): Json<RenameNoteRequest>,
) -> AppResult<Json<NoteDocument>> {
    let doc = state
        .vault
        .rename_note(&req.from, &req.to, req.update_links)
        .await?;
    let _ = state.events_tx.send(VaultEvent::NotesChanged);
    Ok(Json(doc))
}

pub async fn create_folder(
    State(state): State<AppState>,
    Json(req): Json<CreateFolderRequest>,
) -> AppResult<Json<serde_json::Value>> {
    let created = state.vault.create_folder(&req.path).await?;
    let _ = state.events_tx.send(VaultEvent::NotesChanged);
    Ok(Json(serde_json::json!({ "path": created })))
}

pub async fn open_daily(
    State(state): State<AppState>,
    body: Option<Json<DailyQuery>>,
) -> AppResult<Json<NoteDocument>> {
    let date = body.and_then(|b| b.0.date);
    let doc = state.vault.open_or_create_daily(date.as_deref()).await?;
    let _ = state.events_tx.send(VaultEvent::NotesChanged);
    Ok(Json(doc))
}

pub async fn search_notes(
    State(state): State<AppState>,
    Query(q): Query<SearchQuery>,
) -> AppResult<Json<Vec<SearchHit>>> {
    let hits = state.vault.search(&q.q, q.tag.as_deref()).await;
    Ok(Json(hits))
}

pub async fn get_graph(
    State(state): State<AppState>,
    Query(q): Query<GraphQuery>,
) -> AppResult<Json<GraphData>> {
    Ok(Json(state.vault.get_graph(q.tags).await))
}

pub async fn list_tags(State(state): State<AppState>) -> AppResult<Json<Vec<TagCount>>> {
    let tags = state
        .vault
        .list_tags()
        .await
        .into_iter()
        .map(|(tag, count)| TagCount { tag, count })
        .collect();
    Ok(Json(tags))
}

pub async fn sync_batch(
    State(state): State<AppState>,
    Json(req): Json<SyncBatchRequest>,
) -> AppResult<Json<SyncBatchResponse>> {
    let res = state.vault.sync_batch(req).await?;
    let _ = state.events_tx.send(VaultEvent::NotesChanged);
    Ok(Json(res))
}

pub async fn upload_attachment(
    State(state): State<AppState>,
    mut multipart: Multipart,
) -> AppResult<Json<serde_json::Value>> {
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(e.to_string()))?
    {
        let name = field.file_name().unwrap_or("attachment.bin").to_string();
        let data = field
            .bytes()
            .await
            .map_err(|e| AppError::BadRequest(e.to_string()))?;
        let rel = state.vault.save_attachment(&name, &data).await?;
        let url = format!("/api/attachments/{rel}");
        return Ok(Json(serde_json::json!({ "path": rel, "url": url })));
    }
    Err(AppError::BadRequest("No file field in multipart request".into()))
}

pub async fn get_attachment(
    State(state): State<AppState>,
    Path(path): Path<String>,
) -> AppResult<impl IntoResponse> {
    let (abs, bytes) = state.vault.read_attachment(&path)?;
    let mime = mime_guess::from_path(&abs).first_or_octet_stream();
    Ok(([(header::CONTENT_TYPE, mime.to_string())], bytes))
}

#[derive(Deserialize)]
pub struct HistoryQuery {
    pub path: String,
    #[serde(default)]
    pub version_id: Option<String>,
}

pub async fn get_history(
    State(state): State<AppState>,
    Query(q): Query<HistoryQuery>,
) -> AppResult<Json<serde_json::Value>> {
    if let Some(vid) = q.version_id {
        let content = state.vault.get_history_content(&q.path, &vid)?;
        return Ok(Json(serde_json::json!({ "version_id": vid, "content": content })));
    }
    let versions: Vec<NoteVersionInfo> = state.vault.list_history(&q.path)?;
    Ok(Json(serde_json::json!({ "versions": versions })))
}

pub async fn restore_history(
    State(state): State<AppState>,
    Json(req): Json<RestoreHistoryRequest>,
) -> AppResult<Json<NoteDocument>> {
    let doc = state.vault.restore_history(&req.path, &req.version_id).await?;
    let _ = state.events_tx.send(VaultEvent::NotesChanged);
    Ok(Json(doc))
}

pub async fn list_trash(State(state): State<AppState>) -> AppResult<Json<Vec<TrashItem>>> {
    Ok(Json(state.vault.list_trash()?))
}

pub async fn restore_trash(
    State(state): State<AppState>,
    Json(req): Json<TrashIdRequest>,
) -> AppResult<Json<NoteDocument>> {
    let doc = state.vault.restore_trash(&req.id).await?;
    let _ = state.events_tx.send(VaultEvent::NotesChanged);
    Ok(Json(doc))
}

pub async fn delete_trash_item(
    State(state): State<AppState>,
    Json(req): Json<TrashIdRequest>,
) -> AppResult<Json<serde_json::Value>> {
    state.vault.delete_trash_item(&req.id)?;
    Ok(Json(serde_json::json!({ "deleted": req.id })))
}

pub async fn empty_trash(State(state): State<AppState>) -> AppResult<Json<serde_json::Value>> {
    let removed = state.vault.empty_trash()?;
    Ok(Json(serde_json::json!({ "removed": removed })))
}
