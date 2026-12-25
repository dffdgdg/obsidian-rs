pub mod calendar;
pub mod git;
pub mod notes;
pub mod tunnel;

use crate::api::tunnel::resolve_role;
use crate::state::AppState;
use crate::vault::watcher::VaultEvent;
use axum::{
    body::Body,
    extract::{ConnectInfo, Request, State},
    http::{header, Method, StatusCode, Uri},
    middleware::{self, Next},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse, Response,
    },
    routing::{get, post},
    Json, Router,
};
use futures_util::stream::Stream;
use rust_embed::RustEmbed;
use std::convert::Infallible;
use std::net::SocketAddr;
use std::path::PathBuf;
use tokio_stream::{wrappers::BroadcastStream, StreamExt};
use tower_http::cors::{Any, CorsLayer};

#[derive(RustEmbed)]
#[folder = "web/"]
struct WebAssets;

pub fn build_router(state: AppState) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    Router::new()
        // Health & Auth
        .route("/api/health", get(health))
        .route("/api/auth/session", get(tunnel::auth_session))
        .route("/api/auth/login", post(tunnel::auth_login))
        .route("/api/auth/logout", post(tunnel::auth_logout))
        // Cloudflare Tunnel
        .route("/api/tunnel/status", get(tunnel::tunnel_status))
        .route("/api/tunnel/start", post(tunnel::tunnel_start))
        .route("/api/tunnel/stop", post(tunnel::tunnel_stop))
        .route("/api/tunnel/access", post(tunnel::tunnel_access))
        // Notes & Trash & History API
        .route("/api/info", get(git::get_app_info))
        .route("/api/events", get(sse_events))
        .route("/api/tree", get(notes::get_tree))
        .route("/api/notes", get(notes::list_notes).post(notes::save_note))
        .route("/api/notes/all", get(notes::list_all_notes_full))
        .route("/api/notes/item", get(notes::get_note).delete(notes::delete_note))
        .route("/api/notes/rename", post(notes::rename_note))
        .route("/api/notes/daily", post(notes::open_daily))
        .route("/api/notes/history", get(notes::get_history))
        .route("/api/notes/history/restore", post(notes::restore_history))
        .route("/api/trash", get(notes::list_trash))
        .route("/api/trash/restore", post(notes::restore_trash))
        .route("/api/trash/delete", post(notes::delete_trash_item))
        .route("/api/trash/empty", post(notes::empty_trash))
        .route("/api/folders", post(notes::create_folder))
        .route("/api/search", get(notes::search_notes))
        .route("/api/graph", get(notes::get_graph))
        .route("/api/tags", get(notes::list_tags))
        .route("/api/sync", post(notes::sync_batch))
        .route("/api/attachments", post(notes::upload_attachment))
        .route("/api/attachments/{*path}", get(notes::get_attachment))
        // Calendar / Friends API
        .route("/api/friends", get(calendar::list_friends).post(calendar::upsert_friend))
        .route("/api/friends/{id}", get(calendar::get_friend).put(calendar::update_friend).delete(calendar::delete_friend))
        .route("/api/friends/{id}/events", post(calendar::add_friend_event))
        .route("/api/friends/{id}/events/{event_id}", delete_path_handler())
        .route("/api/calendar/now", get(calendar::calendar_now))
        .route("/api/calendar/timeline", get(calendar::calendar_timeline))
        .route("/api/calendar/mutual", post(calendar::calendar_mutual))
        .route("/api/calendar/import-ics", post(calendar::import_ics))
        .route("/api/calendar/refresh-ics", post(calendar::refresh_ics))
        .route("/api/calendar/export-ics/{id}", get(calendar::export_ics))
        // Git sync API
        .route("/api/git/status", get(git::git_status))
        .route("/api/git/init", post(git::git_init))
        .route("/api/git/sync", post(git::git_sync))
        // Static PWA frontend
        .route("/", get(serve_index))
        .route("/{*path}", get(serve_static))
        .layer(middleware::from_fn_with_state(state.clone(), access_guard))
        .layer(cors)
        .with_state(state)
}

fn delete_path_handler() -> axum::routing::MethodRouter<AppState> {
    axum::routing::delete(calendar::delete_friend_event)
}

async fn access_guard(
    State(state): State<AppState>,
    req: Request<Body>,
    next: Next,
) -> Response {
    let path = req.uri().path();
    if !path.starts_with("/api/")
        || path == "/api/health"
        || path.starts_with("/api/auth/")
    {
        return next.run(req).await;
    }

    let addr = req.extensions().get::<ConnectInfo<SocketAddr>>().map(|c| c.0);
    let role = resolve_role(&state, addr, req.headers()).await;
    if role == "owner" {
        return next.run(req).await;
    }

    if role == "locked" {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({
                "error": "unauthorized",
                "message": "Требуется PIN-код для доступа"
            })),
        )
            .into_response();
    }

    // role == "guest": read-only calendar endpoints only!
    let method = req.method().clone();
    let allowed = (method == Method::GET
        && (path == "/api/friends"
            || path == "/api/calendar/now"
            || path == "/api/calendar/timeline"
            || path.starts_with("/api/calendar/export-ics/")
            || path == "/api/events"))
        || (method == Method::POST && path == "/api/calendar/mutual");

    if allowed {
        return next.run(req).await;
    }

    (
        StatusCode::FORBIDDEN,
        Json(serde_json::json!({
            "error": "guest_readonly",
            "message": "Гостевой режим: разрешён только просмотр календаря"
        })),
    )
        .into_response()
}

async fn health() -> &'static str {
    "ok"
}

async fn sse_events(
    State(state): State<AppState>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let rx = state.events_tx.subscribe();
    let stream = BroadcastStream::new(rx).filter_map(|msg| match msg {
        Ok(VaultEvent::NotesChanged) => Some(Ok(Event::default().event("notes").data("changed"))),
        Ok(VaultEvent::FriendsChanged) => {
            Some(Ok(Event::default().event("friends").data("changed")))
        }
        Err(_) => None,
    });
    Sse::new(stream).keep_alive(KeepAlive::default())
}

async fn serve_index(State(state): State<AppState>) -> Response {
    serve_asset(&state, "index.html")
}

async fn serve_static(State(state): State<AppState>, uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    if path.starts_with("api/") {
        return StatusCode::NOT_FOUND.into_response();
    }
    if path.is_empty() {
        return serve_asset(&state, "index.html");
    }
    serve_asset(&state, path)
}

fn serve_asset(state: &AppState, rel_path: &str) -> Response {
    let clean = rel_path.replace("..", "");
    if state.dev_web {
        let disk_path = PathBuf::from("web").join(&clean);
        if disk_path.is_file() {
            if let Ok(bytes) = std::fs::read(&disk_path) {
                let mime = mime_guess::from_path(&clean).first_or_octet_stream();
                return ([(header::CONTENT_TYPE, mime.as_ref())], bytes).into_response();
            }
        }
    }

    if let Some(asset) = WebAssets::get(&clean) {
        let mime = mime_guess::from_path(&clean).first_or_octet_stream();
        return (
            [
                (header::CONTENT_TYPE, mime.as_ref()),
                (header::CACHE_CONTROL, "no-cache"),
            ],
            asset.data.into_owned(),
        )
            .into_response();
    }

    if !clean.contains('.') {
        if let Some(index) = WebAssets::get("index.html") {
            return ([(header::CONTENT_TYPE, "text/html; charset=utf-8")], index.data.into_owned())
                .into_response();
        }
    }

    StatusCode::NOT_FOUND.into_response()
}
