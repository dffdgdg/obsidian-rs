use crate::error::{AppError, AppResult};
use crate::models::calendar::{
    AvailabilityStatus, CalendarEvent, CycleDayTemplate, Friend, ScheduleRule, TimeRange,
};
use chrono::Local;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::RwLock;
use uuid::Uuid;

#[derive(Clone)]
pub struct FriendStore {
    dir: PathBuf,
    friends: Arc<RwLock<HashMap<String, Friend>>>,
}

impl FriendStore {
    pub async fn new(vault_root: &Path) -> AppResult<Self> {
        let dir = vault_root.join(".obsidian-rust").join("friends");
        fs::create_dir_all(&dir)?;
        let store = Self {
            dir,
            friends: Arc::new(RwLock::new(HashMap::new())),
        };
        store.reload().await?;
        Ok(store)
    }

    pub async fn reload(&self) -> AppResult<()> {
        let dir = self.dir.clone();
        let loaded = tokio::task::spawn_blocking(move || -> AppResult<HashMap<String, Friend>> {
            let mut map = HashMap::new();
            if !dir.exists() {
                return Ok(map);
            }
            for entry in fs::read_dir(&dir)? {
                let entry = entry?;
                let path = entry.path();
                if path.extension().is_some_and(|e| e.eq_ignore_ascii_case("json")) {
                    if let Ok(raw) = fs::read_to_string(&path) {
                        if let Ok(friend) = serde_json::from_str::<Friend>(&raw) {
                            map.insert(friend.id.clone(), friend);
                        }
                    }
                }
            }
            Ok(map)
        })
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

        let mut guard = self.friends.write().await;
        *guard = loaded;
        Ok(())
    }

    pub async fn is_empty(&self) -> bool {
        self.friends.read().await.is_empty()
    }

    pub async fn ensure_self_profile(&self) -> AppResult<()> {
        let has_self = self.friends.read().await.values().any(|f| f.is_self || f.id == "me");
        if !has_self {
            let me = Friend {
                id: "me".into(),
                name: "Я (Мои планы)".into(),
                is_self: true,
                color: "#8b5cf6".into(),
                emoji: "Я".into(),
                group: "Личное".into(),
                work_label: "Личные события и планы".into(),
                note_path: None,
                contact: None,
                tz_offset_minutes: None,
                rules: vec![],
                events: vec![],
                ics_urls: vec![],
                updated_at: chrono::Utc::now().timestamp_millis(),
            };
            self.upsert(me).await?;
        }
        Ok(())
    }

    pub async fn seed_demo_friends(&self) -> AppResult<()> {
        let today = Local::now().date_naive().format("%Y-%m-%d").to_string();
        let now_ms = chrono::Utc::now().timestamp_millis();

        let me = Friend {
            id: "me".into(),
            name: "Я (Мои планы)".into(),
            is_self: true,
            color: "#8b5cf6".into(),
            emoji: "Я".into(),
            group: "Личное".into(),
            work_label: "Личные события и дела".into(),
            note_path: None,
            contact: None,
            tz_offset_minutes: None,
            rules: vec![],
            events: vec![CalendarEvent {
                id: "demo-me-1".into(),
                title: "Проверить планы на неделю".into(),
                start: format!("{today}T19:00"),
                end: format!("{today}T20:00"),
                all_day: false,
                status: AvailabilityStatus::Busy,
                source: "manual".into(),
                ics_uid: None,
                notes: None,
                recurrence: None,
            }],
            ics_urls: vec![],
            updated_at: now_ms,
        };

        let alex = Friend {
            id: "demo-alex".into(),
            name: "Алексей (Пример)".into(),
            is_self: false,
            color: "#3b82f6".into(),
            emoji: "А".into(),
            group: "Друзья".into(),
            work_label: "5/2 + подработка в Сб".into(),
            note_path: None,
            contact: Some("@alex".into()),
            tz_offset_minutes: None,
            rules: vec![
                ScheduleRule::Weekly {
                    name: Some("Основная работа 5/2".into()),
                    days: vec![1, 2, 3, 4, 5],
                    ranges: vec![TimeRange {
                        start: "09:00".into(),
                        end: "18:00".into(),
                        label: Some("Офис 5/2".into()),
                        status: AvailabilityStatus::Busy,
                    }],
                    valid_from: None,
                    valid_until: None,
                },
                ScheduleRule::Weekly {
                    name: Some("Подработка по субботам".into()),
                    days: vec![6],
                    ranges: vec![TimeRange {
                        start: "11:00".into(),
                        end: "15:00".into(),
                        label: Some("Подработка (Сб)".into()),
                        status: AvailabilityStatus::Busy,
                    }],
                    valid_from: None,
                    valid_until: None,
                },
            ],
            events: vec![],
            ics_urls: vec![],
            updated_at: now_ms,
        };

        let maria = Friend {
            id: "demo-maria".into(),
            name: "Мария (Пример)".into(),
            is_self: false,
            color: "#ec4899".into(),
            emoji: "М".into(),
            group: "Друзья".into(),
            work_label: "Смены 2/2 (08:00–20:00)".into(),
            note_path: None,
            contact: Some("@maria".into()),
            tz_offset_minutes: None,
            rules: vec![ScheduleRule::Cycle {
                name: Some("Смены 2 через 2".into()),
                anchor_date: today,
                pattern: vec![
                    CycleDayTemplate {
                        label: "Смена 2/2".into(),
                        ranges: vec![TimeRange {
                            start: "08:00".into(),
                            end: "20:00".into(),
                            label: Some("Смена 2/2".into()),
                            status: AvailabilityStatus::Busy,
                        }],
                    },
                    CycleDayTemplate {
                        label: "Смена 2/2".into(),
                        ranges: vec![TimeRange {
                            start: "08:00".into(),
                            end: "20:00".into(),
                            label: Some("Смена 2/2".into()),
                            status: AvailabilityStatus::Busy,
                        }],
                    },
                    CycleDayTemplate {
                        label: "Выходной".into(),
                        ranges: vec![],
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
            updated_at: now_ms,
        };

        self.upsert(me).await?;
        self.upsert(alex).await?;
        self.upsert(maria).await?;
        Ok(())
    }

    pub async fn list(&self) -> Vec<Friend> {
        let guard = self.friends.read().await;
        let mut list: Vec<Friend> = guard.values().cloned().collect();
        list.sort_by(|a, b| b.is_self.cmp(&a.is_self).then(a.name.cmp(&b.name)));
        list
    }

    pub async fn get(&self, id: &str) -> AppResult<Friend> {
        self.friends
            .read()
            .await
            .get(id)
            .cloned()
            .ok_or_else(|| AppError::NotFound(format!("Friend '{id}' not found")))
    }

    pub async fn upsert(&self, mut friend: Friend) -> AppResult<Friend> {
        if friend.id.trim().is_empty() {
            friend.id = Uuid::new_v4().to_string();
        }
        // Sanitize id to safe filename characters
        friend.id = friend
            .id
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || matches!(c, '-' | '_') {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        if friend.name.trim().is_empty() {
            return Err(AppError::BadRequest("Friend name cannot be empty".into()));
        }
        friend.updated_at = chrono::Utc::now().timestamp_millis();

        let file_path = self.dir.join(format!("{}.json", friend.id));
        let json_str = serde_json::to_string_pretty(&friend)?;
        fs::write(&file_path, json_str.as_bytes())?;

        self.friends
            .write()
            .await
            .insert(friend.id.clone(), friend.clone());
        Ok(friend)
    }

    pub async fn delete(&self, id: &str) -> AppResult<()> {
        let safe_id: String = id
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || matches!(c, '-' | '_') {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let file_path = self.dir.join(format!("{safe_id}.json"));
        if file_path.exists() {
            fs::remove_file(&file_path)?;
        }
        let removed = self.friends.write().await.remove(&safe_id);
        if removed.is_none() {
            return Err(AppError::NotFound(format!("Friend '{id}' not found")));
        }
        Ok(())
    }
}
