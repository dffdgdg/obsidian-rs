use crate::api::tunnel::{resolve_role, MaybeConnectInfo};
use crate::calendar::engine::{compute_now_statuses, find_mutual_free_slots, resolve_friend_day};
use crate::calendar::ics::{export_friend_ics, parse_ics_events};
use crate::error::{AppError, AppResult};
use crate::models::calendar::{
    CalendarEvent, Friend, FriendDaySchedule, FriendNowStatus, ImportIcsRequest, MutualFreeSlot,
    MutualQuery,
};
use crate::state::AppState;
use crate::vault::watcher::VaultEvent;
use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap},
    response::IntoResponse,
    Json,
};
use chrono::{Duration, Local, NaiveDate};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Deserialize)]
pub struct TimelineQuery {
    #[serde(default)]
    pub start_date: Option<String>,
    #[serde(default = "default_days")]
    pub days: i64,
}

fn default_days() -> i64 {
    1
}

#[derive(Serialize)]
pub struct TimelineDay {
    pub date: String,
    pub friends: Vec<FriendDaySchedule>,
}

#[derive(Serialize)]
pub struct TimelineResponse {
    pub start_date: String,
    pub days: Vec<TimelineDay>,
}

fn redact_friend_for_guest(mut f: Friend) -> Friend {
    f.contact = None;
    f.note_path = None;
    f.ics_urls.clear();
    for ev in &mut f.events {
        ev.notes = None;
    }
    f
}

pub async fn list_friends(
    State(state): State<AppState>,
    MaybeConnectInfo(addr): MaybeConnectInfo,
    headers: HeaderMap,
) -> AppResult<Json<Vec<Friend>>> {
    let role = resolve_role(&state, addr, &headers).await;
    let list = state.friends.list().await;
    if role == "guest" {
        return Ok(Json(list.into_iter().map(redact_friend_for_guest).collect()));
    }
    Ok(Json(list))
}

pub async fn get_friend(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<Friend>> {
    Ok(Json(state.friends.get(&id).await?))
}

pub async fn upsert_friend(
    State(state): State<AppState>,
    Json(friend): Json<Friend>,
) -> AppResult<Json<Friend>> {
    let saved = state.friends.upsert(friend).await?;
    let _ = state.events_tx.send(VaultEvent::FriendsChanged);
    Ok(Json(saved))
}

pub async fn update_friend(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(mut friend): Json<Friend>,
) -> AppResult<Json<Friend>> {
    friend.id = id;
    let saved = state.friends.upsert(friend).await?;
    let _ = state.events_tx.send(VaultEvent::FriendsChanged);
    Ok(Json(saved))
}

pub async fn delete_friend(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<serde_json::Value>> {
    state.friends.delete(&id).await?;
    let _ = state.events_tx.send(VaultEvent::FriendsChanged);
    Ok(Json(serde_json::json!({ "deleted": id })))
}

pub async fn add_friend_event(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(mut event): Json<CalendarEvent>,
) -> AppResult<Json<Friend>> {
    let mut friend = state.friends.get(&id).await?;
    if event.id.trim().is_empty() {
        event.id = Uuid::new_v4().to_string();
    }
    friend.events.push(event);
    let saved = state.friends.upsert(friend).await?;
    let _ = state.events_tx.send(VaultEvent::FriendsChanged);
    Ok(Json(saved))
}

pub async fn delete_friend_event(
    State(state): State<AppState>,
    Path((id, event_id)): Path<(String, String)>,
) -> AppResult<Json<Friend>> {
    let mut friend = state.friends.get(&id).await?;
    friend.events.retain(|e| e.id != event_id);
    let saved = state.friends.upsert(friend).await?;
    let _ = state.events_tx.send(VaultEvent::FriendsChanged);
    Ok(Json(saved))
}

pub async fn calendar_now(
    State(state): State<AppState>,
    MaybeConnectInfo(addr): MaybeConnectInfo,
    headers: HeaderMap,
) -> AppResult<Json<Vec<FriendNowStatus>>> {
    let role = resolve_role(&state, addr, &headers).await;
    let friends = state.friends.list().await;
    let mut statuses = compute_now_statuses(&friends);
    if role == "guest" {
        for s in &mut statuses {
            s.note_path = None;
        }
    }
    Ok(Json(statuses))
}

pub async fn calendar_timeline(
    State(state): State<AppState>,
    Query(q): Query<TimelineQuery>,
) -> AppResult<Json<TimelineResponse>> {
    let start = match q.start_date.as_deref() {
        Some(s) if !s.trim().is_empty() => NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d")
            .map_err(|_| AppError::BadRequest("Invalid start_date (expected YYYY-MM-DD)".into()))?,
        _ => Local::now().date_naive(),
    };
    let num_days = q.days.clamp(1, 62);
    let friends = state.friends.list().await;

    let mut days = Vec::with_capacity(num_days as usize);
    for offset in 0..num_days {
        let d = start + Duration::days(offset);
        let schedules = friends.iter().map(|f| resolve_friend_day(f, d)).collect();
        days.push(TimelineDay {
            date: d.format("%Y-%m-%d").to_string(),
            friends: schedules,
        });
    }

    Ok(Json(TimelineResponse {
        start_date: start.format("%Y-%m-%d").to_string(),
        days,
    }))
}

pub async fn calendar_mutual(
    State(state): State<AppState>,
    Json(query): Json<MutualQuery>,
) -> AppResult<Json<Vec<MutualFreeSlot>>> {
    let friends = state.friends.list().await;
    Ok(Json(find_mutual_free_slots(&friends, &query)))
}

pub async fn import_ics(
    State(state): State<AppState>,
    Json(req): Json<ImportIcsRequest>,
) -> AppResult<Json<serde_json::Value>> {
    let mut friend = state.friends.get(&req.friend_id).await?;

    let (raw_ics, source_name) = if let Some(content) = req.ics_content.as_deref() {
        if !content.trim().is_empty() {
            (content.to_string(), "ics".to_string())
        } else {
            return Err(AppError::BadRequest("ICS content is empty".into()));
        }
    } else if let Some(url) = req.ics_url.as_deref() {
        let trimmed_url = url.trim().replace("webcal://", "https://");
        if trimmed_url.is_empty() {
            return Err(AppError::BadRequest("ICS URL is empty".into()));
        }
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .build()
            .map_err(|e| AppError::Internal(e.to_string()))?;
        let resp = client
            .get(&trimmed_url)
            .send()
            .await
            .map_err(|e| AppError::BadRequest(format!("Failed to fetch ICS URL: {e}")))?;
        if !resp.status().is_success() {
            return Err(AppError::BadRequest(format!(
                "ICS URL returned HTTP {}",
                resp.status()
            )));
        }
        let text = resp
            .text()
            .await
            .map_err(|e| AppError::BadRequest(format!("Failed to read ICS body: {e}")))?;
        if !friend.ics_urls.contains(&trimmed_url) {
            friend.ics_urls.push(trimmed_url);
        }
        (text, "ics_url".to_string())
    } else {
        return Err(AppError::BadRequest(
            "Provide either ics_content or ics_url".into(),
        ));
    };

    let parsed = parse_ics_events(&raw_ics, req.horizon_days, &source_name);
    let imported_count = parsed.len();

    if req.replace_ics_events {
        friend
            .events
            .retain(|e| e.source != "ics" && e.source != "ics_url");
    }
    friend.events.extend(parsed);

    let saved = state.friends.upsert(friend).await?;
    let _ = state.events_tx.send(VaultEvent::FriendsChanged);

    Ok(Json(serde_json::json!({
        "imported": imported_count,
        "friend": saved,
    })))
}

pub async fn export_ics(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<impl IntoResponse> {
    let friend = state.friends.get(&id).await?;
    let today = Local::now().date_naive();
    let start = today - Duration::days(7);
    let end = today + Duration::days(60);
    let ics = export_friend_ics(&friend, start, end);
    let disp = format!("attachment; filename=\"{}.ics\"", friend.id);
    Ok((
        [
            (header::CONTENT_TYPE, "text/calendar; charset=utf-8".to_string()),
            (header::CONTENT_DISPOSITION, disp),
        ],
        ics,
    ))
}

pub async fn refresh_all_ics_feeds(state: &AppState) -> (usize, usize) {
    let friends = state.friends.list().await;
    let Ok(client) = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
    else {
        return (0, 0);
    };

    let mut refreshed_friends = 0usize;
    let mut total_events = 0usize;

    for mut f in friends {
        if f.ics_urls.is_empty() {
            continue;
        }
        let mut fetched_events = Vec::new();
        let mut any_ok = false;
        for url in &f.ics_urls {
            if let Ok(resp) = client.get(url).send().await {
                if resp.status().is_success() {
                    if let Ok(text) = resp.text().await {
                        any_ok = true;
                        fetched_events.extend(parse_ics_events(&text, 120, "ics_url"));
                    }
                }
            }
        }
        if any_ok {
            f.events.retain(|e| e.source != "ics_url");
            total_events += fetched_events.len();
            f.events.extend(fetched_events);
            if state.friends.upsert(f).await.is_ok() {
                refreshed_friends += 1;
            }
        }
    }

    if refreshed_friends > 0 {
        let _ = state.events_tx.send(VaultEvent::FriendsChanged);
    }
    (refreshed_friends, total_events)
}

pub async fn refresh_ics(State(state): State<AppState>) -> AppResult<Json<serde_json::Value>> {
    let (profiles_updated, events_loaded) = refresh_all_ics_feeds(&state).await;
    Ok(Json(serde_json::json!({
        "profiles_updated": profiles_updated,
        "events_loaded": events_loaded
    })))
}
