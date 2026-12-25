use crate::error::{AppError, AppResult};
use crate::git_sync::{
    find_git_binary, get_status, init_repo, sync_repo, GitActionResult, GitInitRequest,
    GitStatusInfo, GitSyncRequest,
};
use crate::state::AppState;
use crate::vault::watcher::VaultEvent;
use axum::{extract::State, Json};
use qrcode::{render::svg, QrCode};
use serde::Serialize;

#[derive(Serialize)]
pub struct AppInfo {
    pub name: String,
    pub version: String,
    pub vault_path: String,
    pub port: u16,
    pub urls: Vec<String>,
    pub primary_mobile_url: String,
    pub qr_svg: String,
    pub git_available: bool,
}

pub async fn get_app_info(State(state): State<AppState>) -> AppResult<Json<AppInfo>> {
    let mut urls = vec![format!("http://localhost:{}", state.port)];
    if let Ok(ip) = local_ip_address::local_ip() {
        let lan_url = format!("http://{}:{}", ip, state.port);
        if !urls.contains(&lan_url) {
            urls.push(lan_url);
        }
    }
    let primary_mobile_url = urls
        .iter()
        .find(|u| !u.contains("localhost"))
        .cloned()
        .unwrap_or_else(|| urls[0].clone());

    let qr_svg = QrCode::new(primary_mobile_url.as_bytes())
        .map(|code| {
            code.render::<svg::Color>()
                .min_dimensions(180, 180)
                .dark_color(svg::Color("#111827"))
                .light_color(svg::Color("#ffffff"))
                .build()
        })
        .unwrap_or_default();

    Ok(Json(AppInfo {
        name: "Obsidian RS".into(),
        version: env!("CARGO_PKG_VERSION").into(),
        vault_path: state.vault_root.to_string_lossy().to_string(),
        port: state.port,
        urls,
        primary_mobile_url,
        qr_svg,
        git_available: find_git_binary().is_some(),
    }))
}

pub async fn git_status(State(state): State<AppState>) -> AppResult<Json<GitStatusInfo>> {
    let root = state.vault_root.clone();
    let info = tokio::task::spawn_blocking(move || get_status(&root))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    Ok(Json(info))
}

pub async fn git_init(
    State(state): State<AppState>,
    Json(req): Json<GitInitRequest>,
) -> AppResult<Json<GitActionResult>> {
    let root = state.vault_root.clone();
    let res = tokio::task::spawn_blocking(move || init_repo(&root, req))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;
    Ok(Json(res))
}

pub async fn git_sync(
    State(state): State<AppState>,
    Json(req): Json<GitSyncRequest>,
) -> AppResult<Json<GitActionResult>> {
    let root = state.vault_root.clone();
    let res = tokio::task::spawn_blocking(move || sync_repo(&root, req))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

    // Rescan vault & friends after git pull
    let _ = state.vault.rescan().await;
    let _ = state.friends.reload().await;
    let _ = state.events_tx.send(VaultEvent::NotesChanged);
    let _ = state.events_tx.send(VaultEvent::FriendsChanged);

    Ok(Json(res))
}
