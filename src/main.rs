mod api;
mod calendar;
mod error;
mod git_sync;
mod models;
mod state;
mod tunnel;
mod vault;

use crate::api::build_router;
use crate::api::calendar::refresh_all_ics_feeds;
use crate::calendar::store::FriendStore;
use crate::state::AppState;
use crate::tunnel::{ShareMode, StartTunnelRequest, TunnelManager};
use crate::vault::store::VaultStore;
use crate::vault::watcher::{start_watcher, VaultEvent};
use clap::Parser;
use std::net::SocketAddr;
use std::path::PathBuf;
use tokio::sync::broadcast;
use tracing::{info, warn};
use tracing_subscriber::EnvFilter;

#[derive(Parser, Debug)]
#[command(name = "obsidian-rs", about = "Obsidian-compatible Markdown notes & friends availability calendar")]
struct Cli {
    /// Path to the Markdown vault directory
    #[arg(long, env = "OBSIDIAN_VAULT", default_value = "./vault")]
    vault: PathBuf,

    /// HTTP host to bind
    #[arg(long, env = "OBSIDIAN_HOST", default_value = "0.0.0.0")]
    host: String,

    /// HTTP port to listen on
    #[arg(long, env = "OBSIDIAN_PORT", default_value_t = 3000)]
    port: u16,

    /// Serve web/ files from disk instead of embedded bundle (for frontend dev)
    #[arg(long, env = "OBSIDIAN_DEV_WEB", default_value_t = false)]
    dev_web: bool,

    /// Automatically open the web app in default browser on Windows/macOS/Linux
    #[arg(long, default_value_t = false)]
    open: bool,

    /// Automatically start Cloudflare Quick Tunnel on startup
    #[arg(long, env = "OBSIDIAN_TUNNEL", default_value_t = false)]
    tunnel: bool,

    /// Share mode for remote access: guest_calendar, pin, or open
    #[arg(long, env = "OBSIDIAN_SHARE_MODE", default_value = "guest_calendar")]
    share_mode: String,

    /// Optional owner PIN code for remote access protection
    #[arg(long, env = "OBSIDIAN_PIN")]
    pin: Option<String>,
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let cli = Cli::parse();
    let vault_root = if cli.vault.is_absolute() {
        cli.vault.clone()
    } else {
        std::env::current_dir()?.join(&cli.vault)
    };

    let vault = VaultStore::new(vault_root.clone()).await?;
    let friends = FriendStore::new(&vault_root).await?;

    if vault.is_empty_vault() {
        info!("Initializing starter notes in {:?}", vault_root);
        vault.seed_starter_notes().await?;
    }
    if friends.is_empty().await && vault.list_notes_meta().await.len() <= 5 {
        if let Err(e) = friends.seed_demo_friends().await {
            warn!("Could not seed demo friends: {e}");
        }
    }
    friends.ensure_self_profile().await?;

    let (events_tx, _) = broadcast::channel::<VaultEvent>(64);
    let (friends_reload_tx, mut friends_reload_rx) = tokio::sync::mpsc::unbounded_channel();

    let friends_for_reload = friends.clone();
    let events_for_friends = events_tx.clone();
    tokio::spawn(async move {
        while friends_reload_rx.recv().await.is_some() {
            if friends_for_reload.reload().await.is_ok() {
                let _ = events_for_friends.send(VaultEvent::FriendsChanged);
            }
        }
    });

    let _watcher = match start_watcher(
        vault_root.clone(),
        vault.clone(),
        events_tx.clone(),
        friends_reload_tx,
    ) {
        Ok(w) => Some(w),
        Err(e) => {
            warn!("Filesystem watcher could not start: {e}");
            None
        }
    };

    let default_share_mode = match cli.share_mode.trim().to_lowercase().as_str() {
        "pin" => ShareMode::Pin,
        "open" => ShareMode::Open,
        _ => ShareMode::GuestCalendar,
    };
    let tunnel = TunnelManager::new(cli.port, default_share_mode, cli.pin.clone());

    let state = AppState {
        vault,
        friends,
        tunnel: tunnel.clone(),
        events_tx,
        vault_root: vault_root.clone(),
        dev_web: cli.dev_web,
        port: cli.port,
    };

    // Periodic ICS subscription refresher (every 30 minutes)
    let state_for_ics = state.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(1800));
        interval.tick().await; // skip immediate tick at t=0
        loop {
            interval.tick().await;
            let (updated, _) = refresh_all_ics_feeds(&state_for_ics).await;
            if updated > 0 {
                info!("Refreshed {} ICS friend subscriptions", updated);
            }
        }
    });

    let mut startup_tunnel_url: Option<String> = None;
    if cli.tunnel {
        match tunnel
            .start(StartTunnelRequest {
                share_mode: default_share_mode,
                pin: cli.pin.clone(),
                tunnel_token: None,
            })
            .await
        {
            Ok(st) => startup_tunnel_url = st.public_url,
            Err(e) => warn!("Failed to start Cloudflare Tunnel: {e}"),
        }
    }

    let router = build_router(state);
    let addr: SocketAddr = format!("{}:{}", cli.host, cli.port).parse()?;
    let listener = tokio::net::TcpListener::bind(addr).await?;

    println!("==================================================");
    println!("  Obsidian RS запущен!");
    println!("  Vault: {}", vault_root.display());
    println!("  ПК:      http://localhost:{}", cli.port);
    if let Ok(ip) = local_ip_address::local_ip() {
        println!("  Телефон: http://{}:{}", ip, cli.port);
    }
    if let Some(ref pub_url) = startup_tunnel_url {
        println!("  Cloudflare Tunnel: {}", pub_url);
    }
    println!("==================================================");

    if cli.open {
        let url = format!("http://localhost:{}", cli.port);
        #[cfg(windows)]
        let _ = std::process::Command::new("cmd")
            .args(["/C", "start", "", &url])
            .spawn();
    }

    axum::serve(
        listener,
        router.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::calendar::engine::{
        find_mutual_free_slots, resolve_friend_day, resolve_friend_day_with_local_offset,
    };
    use crate::calendar::ics::parse_ics_events;
    use crate::models::calendar::{
        AvailabilityStatus, CalendarEvent, CycleDayTemplate, EventRecurrence, Friend, MutualQuery,
        RecurrenceFreq, ScheduleRule, TimeRange,
    };
    use crate::vault::parser::{parse_note, rewrite_wikilinks};
    use chrono::NaiveDate;

    #[test]
    fn test_markdown_parser_wikilinks_tags_frontmatter() {
        let content = "---\ntags: [rust, obsidian]\naliases:\n  - Home\n---\n\n# Заголовок\nСсылка на [[Другая заметка|Алиас]] и #проект/бэкенд\n- [x] Сделано\n- [ ] В процессе\n```rust\nlet x = \"[[Не ссылка]] #notag\";\n```\n";
        let meta = parse_note("Test.md", content, 100, 200);
        assert_eq!(meta.title, "Test");
        assert!(meta.tags.contains(&"rust".to_string()));
        assert!(meta.tags.contains(&"obsidian".to_string()));
        assert!(meta.tags.contains(&"проект/бэкенд".to_string()));
        assert!(!meta.tags.contains(&"notag".to_string()));
        assert_eq!(meta.links, vec!["Другая заметка".to_string()]);
        assert_eq!(meta.aliases, vec!["Home".to_string()]);
        assert_eq!(meta.tasks_total, 2);
        assert_eq!(meta.tasks_done, 1);
    }

    #[test]
    fn test_rewrite_wikilinks_on_rename() {
        let src = "Смотри [[Old Note|алиас]] и [[Old Note#Раздел]] и ![[Old Note]].";
        let res = rewrite_wikilinks(src, "Old Note.md", "New Note.md").unwrap();
        assert_eq!(
            res,
            "Смотри [[New Note|алиас]] и [[New Note#Раздел]] и ![[New Note]]."
        );
    }

    #[test]
    fn test_cycle_2_2_and_night_shift_spillover() {
        let friend = Friend {
            id: "f1".into(),
            name: "Иван".into(),
            is_self: false,
            color: "#fff".into(),
            emoji: "И".into(),
            group: "Друзья".into(),
            work_label: "Ночь".into(),
            note_path: None,
            contact: None,
            tz_offset_minutes: None,
            rules: vec![ScheduleRule::Cycle {
                name: Some("Ночь 1/1".into()),
                anchor_date: "2026-12-01".into(),
                pattern: vec![
                    CycleDayTemplate {
                        label: "Ночная смена".into(),
                        ranges: vec![TimeRange {
                            start: "20:00".into(),
                            end: "08:00".into(),
                            label: Some("Ночь".into()),
                            status: AvailabilityStatus::Busy,
                        }],
                    },
                    CycleDayTemplate {
                        label: "Выходной".into(),
                        ranges: vec![],
                    },
                ],
                valid_from: None,
                valid_until: None,
            }],
            events: vec![],
            ics_urls: vec![],
            updated_at: 0,
        };

        // Day 0 (2026-12-01): busy 20:00..24:00
        let d0 = resolve_friend_day(&friend, NaiveDate::from_ymd_opt(2026, 12, 1).unwrap());
        assert_eq!(d0.intervals.len(), 1);
        assert_eq!(d0.intervals[0].start_time, "20:00");
        assert_eq!(d0.intervals[0].end_time, "24:00");

        // Day 1 (2026-12-02): spillover 00:00..08:00 from Day 0 night shift!
        let d1 = resolve_friend_day(&friend, NaiveDate::from_ymd_opt(2026, 12, 2).unwrap());
        assert_eq!(d1.intervals.len(), 1);
        assert_eq!(d1.intervals[0].start_time, "00:00");
        assert_eq!(d1.intervals[0].end_time, "08:00");
    }

    #[test]
    fn test_free_override_and_mutual_slots() {
        let f1 = Friend {
            id: "a".into(),
            name: "A".into(),
            is_self: false,
            color: "#111".into(),
            emoji: "A".into(),
            group: "G".into(),
            work_label: "5/2".into(),
            note_path: None,
            contact: None,
            tz_offset_minutes: None,
            rules: vec![ScheduleRule::Weekly {
                name: Some("Офис".into()),
                days: vec![1, 2, 3, 4, 5],
                ranges: vec![TimeRange {
                    start: "09:00".into(),
                    end: "18:00".into(),
                    label: Some("Работа".into()),
                    status: AvailabilityStatus::Busy,
                }],
                valid_from: None,
                valid_until: None,
            }],
            events: vec![CalendarEvent {
                id: "ev1".into(),
                title: "Отгул".into(),
                start: "2026-12-25T09:00".into(),
                end: "2026-12-25T18:00".into(),
                all_day: false,
                status: AvailabilityStatus::Free,
                source: "manual".into(),
                ics_uid: None,
                notes: None,
                recurrence: None,
            }],
            ics_urls: vec![],
            updated_at: 0,
        };

        // 2026-12-25 is Friday; f1 has Free override -> free all day
        let slots = find_mutual_free_slots(
            &[f1],
            &MutualQuery {
                friend_ids: vec!["a".into()],
                start_date: "2026-12-25".into(),
                end_date: "2026-12-25".into(),
                min_duration_minutes: 60,
                window_start: "10:00".into(),
                window_end: "20:00".into(),
            },
        );
        assert_eq!(slots.len(), 1);
        assert_eq!(slots[0].start_time, "10:00");
        assert_eq!(slots[0].end_time, "20:00");
    }

    #[test]
    fn test_multiple_jobs_and_saturday_rule() {
        let f = Friend {
            id: "multi".into(),
            name: "Сергей".into(),
            is_self: false,
            color: "#10b981".into(),
            emoji: "С".into(),
            group: "Друзья".into(),
            work_label: "5/2 + Сб".into(),
            note_path: None,
            contact: None,
            tz_offset_minutes: None,
            rules: vec![
                ScheduleRule::Weekly {
                    name: Some("Основная 5/2".into()),
                    days: vec![1, 2, 3, 4, 5],
                    ranges: vec![TimeRange {
                        start: "09:00".into(),
                        end: "18:00".into(),
                        label: None,
                        status: AvailabilityStatus::Busy,
                    }],
                    valid_from: None,
                    valid_until: None,
                },
                ScheduleRule::Weekly {
                    name: Some("Субботняя смена".into()),
                    days: vec![6],
                    ranges: vec![TimeRange {
                        start: "10:00".into(),
                        end: "15:00".into(),
                        label: None,
                        status: AvailabilityStatus::Busy,
                    }],
                    valid_from: None,
                    valid_until: None,
                },
            ],
            events: vec![],
            ics_urls: vec![],
            updated_at: 0,
        };

        // 2026-12-26 is Saturday
        let sat = resolve_friend_day(&f, NaiveDate::from_ymd_opt(2026, 12, 26).unwrap());
        assert_eq!(sat.intervals.len(), 1);
        assert_eq!(sat.intervals[0].start_time, "10:00");
        assert_eq!(sat.intervals[0].end_time, "15:00");
        assert_eq!(sat.intervals[0].label, "Субботняя смена");

        // 2026-12-28 is Monday
        let mon = resolve_friend_day(&f, NaiveDate::from_ymd_opt(2026, 12, 28).unwrap());
        assert_eq!(mon.intervals.len(), 1);
        assert_eq!(mon.intervals[0].label, "Основная 5/2");
    }

    #[test]
    fn test_friend_timezone_offset_and_spillover() {
        // Owner in Moscow (UTC+3 = +180), friend in New York (UTC-5 = -300 => +8h ahead in Moscow)
        let f_ny = Friend {
            id: "ny".into(),
            name: "NY".into(),
            is_self: false,
            color: "#3b82f6".into(),
            emoji: "N".into(),
            group: "Друзья".into(),
            work_label: "9-18 EST".into(),
            note_path: None,
            contact: None,
            tz_offset_minutes: Some(-300),
            rules: vec![ScheduleRule::Weekly {
                name: Some("NY Office".into()),
                days: vec![1], // Monday in NY
                ranges: vec![TimeRange {
                    start: "09:00".into(),
                    end: "18:00".into(),
                    label: None,
                    status: AvailabilityStatus::Busy,
                }],
                valid_from: None,
                valid_until: None,
            }],
            events: vec![],
            ics_urls: vec![],
            updated_at: 0,
        };

        // Monday 2026-12-28 in Moscow (+180): 09:00..18:00 EST -> 17:00..24:00 Mon + 00:00..02:00 Tue
        let mon = resolve_friend_day_with_local_offset(
            &f_ny,
            NaiveDate::from_ymd_opt(2026, 12, 28).unwrap(),
            180,
        );
        assert_eq!(mon.intervals.len(), 1);
        assert_eq!(mon.intervals[0].start_time, "17:00");
        assert_eq!(mon.intervals[0].end_time, "24:00");

        let tue = resolve_friend_day_with_local_offset(
            &f_ny,
            NaiveDate::from_ymd_opt(2026, 12, 29).unwrap(),
            180,
        );
        assert_eq!(tue.intervals.len(), 1);
        assert_eq!(tue.intervals[0].start_time, "00:00");
        assert_eq!(tue.intervals[0].end_time, "02:00");
    }

    #[test]
    fn test_ics_parsing() {
        let ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:123\r\nSUMMARY:Созвон\r\nDTSTART:20261226T140000\r\nDTEND:20261226T153000\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        let events = parse_ics_events(ics, 30, "ics");
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].title, "Созвон");
        assert_eq!(events[0].start, "2026-12-26T14:00");
        assert_eq!(events[0].end, "2026-12-26T15:30");
    }

    #[tokio::test]
    async fn test_http_end_to_end_notes_calendar_sync() {
        use crate::api::build_router;
        use crate::calendar::store::FriendStore;
        use crate::state::AppState;
        use crate::tunnel::{ShareMode, TunnelManager};
        use crate::vault::store::VaultStore;
        use crate::vault::watcher::VaultEvent;
        use tokio::sync::broadcast;

        let temp_dir = std::env::temp_dir().join(format!("obsidian_rs_test_{}", uuid::Uuid::new_v4()));
        let vault = VaultStore::new(temp_dir.clone()).await.unwrap();
        let friends = FriendStore::new(&temp_dir).await.unwrap();
        vault.seed_starter_notes().await.unwrap();
        friends.seed_demo_friends().await.unwrap();

        let (events_tx, _) = broadcast::channel::<VaultEvent>(16);
        let tunnel = TunnelManager::new(0, ShareMode::GuestCalendar, Some("123456".into()));
        let state = AppState {
            vault,
            friends,
            tunnel,
            events_tx,
            vault_root: temp_dir.clone(),
            dev_web: false,
            port: 0,
        };

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let router = build_router(state);
        let server_handle = tokio::spawn(async move {
            axum::serve(
                listener,
                router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
            )
            .await
            .unwrap();
        });

        let base = format!("http://{addr}");
        let client = reqwest::Client::new();

        async fn post_json(client: &reqwest::Client, url: String, payload: serde_json::Value) -> (u16, serde_json::Value) {
            let resp = client
                .post(url)
                .header("Content-Type", "application/json")
                .body(payload.to_string())
                .send()
                .await
                .unwrap();
            let status = resp.status().as_u16();
            let txt = resp.text().await.unwrap();
            (status, serde_json::from_str(&txt).unwrap())
        }

        async fn get_json(client: &reqwest::Client, url: String) -> (u16, serde_json::Value) {
            let resp = client.get(url).send().await.unwrap();
            let status = resp.status().as_u16();
            let txt = resp.text().await.unwrap();
            (status, serde_json::from_str(&txt).unwrap())
        }

        // 1) Health & PWA static assets embedded in binary
        let health = client.get(format!("{base}/api/health")).send().await.unwrap();
        assert_eq!(health.status(), 200);
        let index = client.get(format!("{base}/")).send().await.unwrap();
        assert_eq!(index.status(), 200);
        assert!(index.text().await.unwrap().contains("Obsidian RS"));

        // 2) Create note, verify backlinks & rename updating links
        let (st_save, _) = post_json(
            &client,
            format!("{base}/api/notes"),
            serde_json::json!({
                "path": "Projects/Alpha.md",
                "content": "# Alpha\nСвязь с [[Beta]] #rust"
            }),
        )
        .await;
        assert_eq!(st_save, 200);

        let (st_save2, _) = post_json(
            &client,
            format!("{base}/api/notes"),
            serde_json::json!({
                "path": "Projects/Beta.md",
                "content": "# Beta\nТекст"
            }),
        )
        .await;
        assert_eq!(st_save2, 200);

        let (_, beta_doc) = get_json(
            &client,
            format!("{base}/api/notes/item?path=Projects/Beta.md"),
        )
        .await;
        assert_eq!(beta_doc["backlinks"].as_array().unwrap().len(), 1);
        let beta_hash = beta_doc["meta"]["hash"].as_str().unwrap().to_string();

        // Rename Beta -> Gamma and ensure Alpha's [[Beta]] link updates!
        let (st_ren, _) = post_json(
            &client,
            format!("{base}/api/notes/rename"),
            serde_json::json!({
                "from": "Projects/Beta.md",
                "to": "Projects/Gamma.md",
                "update_links": true
            }),
        )
        .await;
        assert_eq!(st_ren, 200);

        let (_, alpha_doc) = get_json(
            &client,
            format!("{base}/api/notes/item?path=Projects/Alpha.md"),
        )
        .await;
        assert!(alpha_doc["content"].as_str().unwrap().contains("[[Gamma]]"));

        // 3) Offline Sync conflict copy test
        let (_, sync_res) = post_json(
            &client,
            format!("{base}/api/sync"),
            serde_json::json!({
                "changes": [{
                    "path": "Projects/Alpha.md",
                    "content": "# Alpha (phone offline edit)",
                    "deleted": false,
                    "base_hash": beta_hash, // mismatched stale hash triggers conflict copy!
                    "client_updated_at": 123456
                }]
            }),
        )
        .await;
        assert_eq!(sync_res["conflicts"].as_array().unwrap().len(), 1);

        // 4) Friends Calendar: now, timeline, mutual slots, ICS import/export
        let (_, now_list) = get_json(&client, format!("{base}/api/calendar/now")).await;
        assert_eq!(now_list.as_array().unwrap().len(), 3);

        let (_, mutual) = post_json(
            &client,
            format!("{base}/api/calendar/mutual"),
            serde_json::json!({
                "friend_ids": ["demo-alex", "demo-maria"],
                "start_date": "2026-12-26",
                "end_date": "2026-12-28",
                "min_duration_minutes": 60,
                "window_start": "09:00",
                "window_end": "23:00"
            }),
        )
        .await;
        assert!(!mutual.as_array().unwrap().is_empty());

        let ics_export = client
            .get(format!("{base}/api/calendar/export-ics/demo-alex"))
            .send()
            .await
            .unwrap();
        assert_eq!(ics_export.status(), 200);
        assert!(ics_export.text().await.unwrap().contains("BEGIN:VCALENDAR"));

        // 5) Graph & Info endpoints
        let (_, graph) = get_json(&client, format!("{base}/api/graph?tags=true")).await;
        assert!(!graph["nodes"].as_array().unwrap().is_empty());

        let (_, info) = get_json(&client, format!("{base}/api/info")).await;
        assert!(info["qr_svg"].as_str().unwrap().contains("<svg"));

        // 6) Note version history & safe Trash restore
        let (st_edit, _) = post_json(
            &client,
            format!("{base}/api/notes"),
            serde_json::json!({
                "path": "Projects/Alpha.md",
                "content": "# Alpha v2\nНовое содержимое"
            }),
        )
        .await;
        assert_eq!(st_edit, 200);

        let (_, hist_res) = get_json(
            &client,
            format!("{base}/api/notes/history?path=Projects/Alpha.md"),
        )
        .await;
        let versions = hist_res["versions"].as_array().unwrap();
        assert!(!versions.is_empty());
        let first_ver = versions[0]["id"].as_str().unwrap().to_string();

        let (st_hist_rest, restored_hist) = post_json(
            &client,
            format!("{base}/api/notes/history/restore"),
            serde_json::json!({
                "path": "Projects/Alpha.md",
                "version_id": first_ver
            }),
        )
        .await;
        assert_eq!(st_hist_rest, 200);
        assert!(restored_hist["content"].as_str().unwrap().contains("[[Gamma]]"));

        // Delete -> moves to trash -> restore
        let del_resp = client
            .delete(format!("{base}/api/notes/item?path=Projects/Gamma.md"))
            .send()
            .await
            .unwrap();
        assert_eq!(del_resp.status(), 200);
        let (_, trash_list) = get_json(&client, format!("{base}/api/trash")).await;
        let trash_arr = trash_list.as_array().unwrap();
        assert_eq!(trash_arr.len(), 1);
        let trash_id = trash_arr[0]["id"].as_str().unwrap().to_string();
        let (st_tr_rest, _) = post_json(
            &client,
            format!("{base}/api/trash/restore"),
            serde_json::json!({ "id": trash_id }),
        )
        .await;
        assert_eq!(st_tr_rest, 200);

        // 7) Remote Cloudflare Proxy Auth & Guest Calendar Mode tests
        let guest_notes = client
            .get(format!("{base}/api/notes"))
            .header("cf-connecting-ip", "1.2.3.4")
            .send()
            .await
            .unwrap();
        assert_eq!(guest_notes.status(), 403);

        let guest_friends_resp = client
            .get(format!("{base}/api/friends"))
            .header("cf-connecting-ip", "1.2.3.4")
            .send()
            .await
            .unwrap();
        assert_eq!(guest_friends_resp.status(), 200);
        let guest_friends: serde_json::Value =
            serde_json::from_str(&guest_friends_resp.text().await.unwrap()).unwrap();
        let guest_alex = guest_friends
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["id"] == "demo-alex")
            .unwrap();
        assert!(guest_alex["contact"].is_null()); // redacted for guests!

        // Switch to strict PIN mode and verify 401 -> login -> 200
        let (st_acc, _) = post_json(
            &client,
            format!("{base}/api/tunnel/access"),
            serde_json::json!({ "share_mode": "pin", "pin": "654321" }),
        )
        .await;
        assert_eq!(st_acc, 200);

        let locked_resp = client
            .get(format!("{base}/api/friends"))
            .header("cf-connecting-ip", "1.2.3.4")
            .send()
            .await
            .unwrap();
        assert_eq!(locked_resp.status(), 401);

        let (st_login, login_body) = post_json(
            &client,
            format!("{base}/api/auth/login"),
            serde_json::json!({ "pin": "654321" }),
        )
        .await;
        assert_eq!(st_login, 200);
        let token = login_body["token"].as_str().unwrap().to_string();

        let unlocked_notes = client
            .get(format!("{base}/api/notes"))
            .header("cf-connecting-ip", "1.2.3.4")
            .header("Authorization", format!("Bearer {token}"))
            .send()
            .await
            .unwrap();
        assert_eq!(unlocked_notes.status(), 200);

        server_handle.abort();
        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[tokio::test]
    async fn test_proxied_guest_without_tunnel_or_pin() {
        use crate::api::build_router;
        use crate::calendar::store::FriendStore;
        use crate::state::AppState;
        use crate::tunnel::{ShareMode, TunnelManager};
        use crate::vault::store::VaultStore;
        use crate::vault::watcher::VaultEvent;
        use tokio::sync::broadcast;

        let temp_dir = std::env::temp_dir().join(format!("obsidian_rs_proxy_{}", uuid::Uuid::new_v4()));
        let vault = VaultStore::new(temp_dir.clone()).await.unwrap();
        let friends = FriendStore::new(&temp_dir).await.unwrap();
        vault.seed_starter_notes().await.unwrap();
        friends.seed_demo_friends().await.unwrap();

        let (events_tx, _) = broadcast::channel::<VaultEvent>(8);
        let tunnel = TunnelManager::new(0, ShareMode::GuestCalendar, None);
        let state = AppState {
            vault,
            friends,
            tunnel,
            events_tx,
            vault_root: temp_dir.clone(),
            dev_web: false,
            port: 0,
        };

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let router = build_router(state);
        let server_handle = tokio::spawn(async move {
            axum::serve(
                listener,
                router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
            )
            .await
            .unwrap();
        });

        let base = format!("http://{addr}");
        let client = reqwest::Client::new();

        let sess_txt = client
            .get(format!("{base}/api/auth/session"))
            .header("cf-connecting-ip", "1.2.3.4")
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        let sess: serde_json::Value = serde_json::from_str(&sess_txt).unwrap();
        assert_eq!(sess["role"], "guest");

        let guest_notes = client
            .get(format!("{base}/api/notes"))
            .header("cf-connecting-ip", "1.2.3.4")
            .send()
            .await
            .unwrap();
        assert_eq!(guest_notes.status(), 403);

        let guest_friends_txt = client
            .get(format!("{base}/api/friends"))
            .header("cf-connecting-ip", "1.2.3.4")
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        let guest_friends: serde_json::Value = serde_json::from_str(&guest_friends_txt).unwrap();
        for f in guest_friends.as_array().unwrap() {
            assert!(f["contact"].is_null());
        }

        server_handle.abort();
        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_recurring_calendar_events() {
        let f = Friend {
            id: "rec".into(),
            name: "Rec".into(),
            is_self: true,
            color: "#8b5cf6".into(),
            emoji: "Я".into(),
            group: "Личное".into(),
            work_label: "".into(),
            note_path: None,
            contact: None,
            tz_offset_minutes: None,
            rules: vec![],
            events: vec![
                CalendarEvent {
                    id: "w1".into(),
                    title: "Созвон по средам".into(),
                    start: "2026-01-07T18:00".into(), // Wednesday
                    end: "2026-01-07T19:00".into(),
                    all_day: false,
                    status: AvailabilityStatus::Busy,
                    source: "manual".into(),
                    ics_uid: None,
                    notes: None,
                    recurrence: Some(EventRecurrence {
                        freq: RecurrenceFreq::Weekly,
                        interval: 1,
                        until: Some("2026-01-21".into()),
                    }),
                },
                CalendarEvent {
                    id: "wd1".into(),
                    title: "Утренний стендап".into(),
                    start: "2026-01-05T09:00".into(), // Monday
                    end: "2026-01-05T09:30".into(),
                    all_day: false,
                    status: AvailabilityStatus::Busy,
                    source: "manual".into(),
                    ics_uid: None,
                    notes: None,
                    recurrence: Some(EventRecurrence {
                        freq: RecurrenceFreq::Weekdays,
                        interval: 1,
                        until: None,
                    }),
                },
                CalendarEvent {
                    id: "m1".into(),
                    title: "Оплата аренды".into(),
                    start: "2026-01-31".into(),
                    end: "2026-01-31".into(),
                    all_day: true,
                    status: AvailabilityStatus::Tentative,
                    source: "manual".into(),
                    ics_uid: None,
                    notes: None,
                    recurrence: Some(EventRecurrence {
                        freq: RecurrenceFreq::Monthly,
                        interval: 1,
                        until: None,
                    }),
                },
            ],
            ics_urls: vec![],
            updated_at: 0,
        };

        // 2026-01-14 (Wed): weekly + weekdays
        let wed = resolve_friend_day(&f, NaiveDate::from_ymd_opt(2026, 1, 14).unwrap());
        assert!(wed.intervals.iter().any(|i| i.label == "Созвон по средам"));
        assert!(wed.intervals.iter().any(|i| i.label == "Утренний стендап"));

        // 2026-01-28 (Wed): past `until: 2026-01-21` -> weekly should NOT appear, weekdays still appears
        let wed_after = resolve_friend_day(&f, NaiveDate::from_ymd_opt(2026, 1, 28).unwrap());
        assert!(!wed_after.intervals.iter().any(|i| i.label == "Созвон по средам"));
        assert!(wed_after.intervals.iter().any(|i| i.label == "Утренний стендап"));

        // 2026-01-10 (Sat): weekdays should NOT appear
        let sat = resolve_friend_day(&f, NaiveDate::from_ymd_opt(2026, 1, 10).unwrap());
        assert!(sat.intervals.is_empty());

        // 2026-02-28 (Sat, last day of Feb): monthly Jan 31 clamps to Feb 28!
        let feb_last = resolve_friend_day(&f, NaiveDate::from_ymd_opt(2026, 2, 28).unwrap());
        assert!(feb_last.intervals.iter().any(|i| i.label == "Оплата аренды"));
    }
}
