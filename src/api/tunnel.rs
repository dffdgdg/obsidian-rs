use crate::error::{AppError, AppResult};
use crate::state::AppState;
use crate::tunnel::{ShareMode, StartTunnelRequest, TunnelStatus, UpdateAccessRequest};
use axum::{
    extract::{ConnectInfo, FromRequestParts, State},
    http::{header, request::Parts, HeaderMap, HeaderValue, StatusCode},
    response::IntoResponse,
    Json,
};
use serde::{Deserialize, Serialize};
use std::convert::Infallible;
use std::net::SocketAddr;

pub struct MaybeConnectInfo(pub Option<SocketAddr>);

impl<S> FromRequestParts<S> for MaybeConnectInfo
where
    S: Send + Sync,
{
    type Rejection = Infallible;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        let addr = parts.extensions.get::<ConnectInfo<SocketAddr>>().map(|c| c.0);
        Ok(MaybeConnectInfo(addr))
    }
}

#[derive(Serialize)]
pub struct SessionInfo {
    pub role: String, // "owner" | "guest" | "locked"
    pub share_mode: ShareMode,
    pub tunnel_running: bool,
    pub has_pin: bool,
}

#[derive(Deserialize)]
pub struct LoginRequest {
    pub pin: String,
}

pub fn extract_cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    let raw = headers.get(header::COOKIE)?.to_str().ok()?;
    for part in raw.split(';') {
        let trimmed = part.trim();
        if let Some((k, v)) = trimmed.split_once('=') {
            if k.trim() == name {
                return Some(v.trim().to_string());
            }
        }
    }
    None
}

pub fn extract_bearer(headers: &HeaderMap) -> Option<String> {
    let raw = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    raw.strip_prefix("Bearer ").map(|s| s.trim().to_string())
}

pub fn has_proxy_headers(headers: &HeaderMap) -> bool {
    headers.contains_key("cf-connecting-ip")
        || headers.contains_key("x-forwarded-for")
        || headers.contains_key("x-real-ip")
        || headers.contains_key("cf-ray")
}

pub fn is_direct_local_request(addr: Option<SocketAddr>, headers: &HeaderMap) -> bool {
    if has_proxy_headers(headers) {
        return false;
    }
    match addr {
        Some(sa) => sa.ip().is_loopback(),
        // In direct ServiceExt unit tests without ConnectInfo, treat as local unless proxy headers are set
        None => true,
    }
}

pub async fn resolve_role(
    state: &AppState,
    addr: Option<SocketAddr>,
    headers: &HeaderMap,
) -> String {
    let mode = state.tunnel.share_mode().await;
    let tunnel_running = state.tunnel.is_tunnel_running().await;
    let has_pin = state.tunnel.has_pin().await;
    let proxied = has_proxy_headers(headers);

    // 1. Direct localhost access (unless proxied) always keeps owner access frictionless
    if is_direct_local_request(addr, headers) {
        return "owner".into();
    }

    // 2. Valid session cookie or Bearer token always grants owner role
    if let Some(tok) = extract_bearer(headers).or_else(|| extract_cookie(headers, "obs_session")) {
        if state.tunnel.is_valid_token(&tok).await {
            return "owner".into();
        }
    }

    // 3. Direct LAN Wi-Fi access (never via Cloudflare/reverse proxy) is open when no tunnel is running and no PIN is set
    if !proxied && !tunnel_running && !has_pin {
        return "owner".into();
    }

    match mode {
        ShareMode::Open => "owner".into(),
        ShareMode::GuestCalendar => "guest".into(),
        ShareMode::Pin => "locked".into(),
    }
}

pub async fn auth_session(
    State(state): State<AppState>,
    MaybeConnectInfo(addr): MaybeConnectInfo,
    headers: HeaderMap,
) -> Json<SessionInfo> {
    let role = resolve_role(&state, addr, &headers).await;
    Json(SessionInfo {
        role,
        share_mode: state.tunnel.share_mode().await,
        tunnel_running: state.tunnel.is_tunnel_running().await,
        has_pin: state.tunnel.has_pin().await,
    })
}

pub async fn auth_login(
    State(state): State<AppState>,
    Json(req): Json<LoginRequest>,
) -> AppResult<impl IntoResponse> {
    let Some(token) = state.tunnel.verify_pin_and_issue_token(&req.pin).await else {
        return Err(AppError::BadRequest("Неверный PIN-код".into()));
    };
    let cookie_val = format!("obs_session={token}; Path=/; HttpOnly; SameSite=Lax");
    let mut headers = HeaderMap::new();
    headers.insert(
        header::SET_COOKIE,
        HeaderValue::from_str(&cookie_val).map_err(|e| AppError::Internal(e.to_string()))?,
    );
    Ok((
        StatusCode::OK,
        headers,
        Json(serde_json::json!({ "ok": true, "role": "owner", "token": token })),
    ))
}

pub async fn auth_logout() -> impl IntoResponse {
    let mut headers = HeaderMap::new();
    headers.insert(
        header::SET_COOKIE,
        HeaderValue::from_static("obs_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax"),
    );
    (StatusCode::OK, headers, Json(serde_json::json!({ "ok": true })))
}

pub async fn tunnel_status(State(state): State<AppState>) -> Json<TunnelStatus> {
    Json(state.tunnel.status(true).await)
}

pub async fn tunnel_start(
    State(state): State<AppState>,
    Json(req): Json<StartTunnelRequest>,
) -> AppResult<Json<TunnelStatus>> {
    Ok(Json(state.tunnel.start(req).await?))
}

pub async fn tunnel_stop(State(state): State<AppState>) -> Json<TunnelStatus> {
    Json(state.tunnel.stop().await)
}

pub async fn tunnel_access(
    State(state): State<AppState>,
    Json(req): Json<UpdateAccessRequest>,
) -> Json<TunnelStatus> {
    Json(state.tunnel.update_access(req).await)
}
