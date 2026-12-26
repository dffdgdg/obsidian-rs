use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum AvailabilityStatus {
    #[default]
    Busy,
    Tentative,
    Sleep,
    Free,
}

impl AvailabilityStatus {
    /// Higher precedence wins when combining overlapping intervals on the same day.
    /// Free (override/vacation/day-off) overrides regular shift busy intervals.
    pub fn priority(self) -> u8 {
        match self {
            AvailabilityStatus::Tentative => 1,
            AvailabilityStatus::Sleep => 2,
            AvailabilityStatus::Busy => 3,
            AvailabilityStatus::Free => 4,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimeRange {
    pub start: String,
    pub end: String,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub status: AvailabilityStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CycleDayTemplate {
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub ranges: Vec<TimeRange>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ScheduleRule {
    Weekly {
        #[serde(default)]
        name: Option<String>,
        /// ISO weekday numbers: 1 = Monday .. 7 = Sunday
        days: Vec<u8>,
        ranges: Vec<TimeRange>,
        #[serde(default)]
        valid_from: Option<String>,
        #[serde(default)]
        valid_until: Option<String>,
    },
    Cycle {
        #[serde(default)]
        name: Option<String>,
        /// YYYY-MM-DD anchor date representing index 0 in `pattern`
        anchor_date: String,
        pattern: Vec<CycleDayTemplate>,
        #[serde(default)]
        valid_from: Option<String>,
        #[serde(default)]
        valid_until: Option<String>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecurrenceFreq {
    Daily,
    Weekly,
    Weekdays,
    Monthly,
    Yearly,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EventRecurrence {
    pub freq: RecurrenceFreq,
    #[serde(default = "default_interval")]
    pub interval: u16,
    #[serde(default)]
    pub until: Option<String>,
}

fn default_interval() -> u16 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CalendarEvent {
    pub id: String,
    pub title: String,
    /// Local datetime in "YYYY-MM-DDTHH:MM" or "YYYY-MM-DD" (for all_day)
    pub start: String,
    pub end: String,
    #[serde(default)]
    pub all_day: bool,
    #[serde(default)]
    pub status: AvailabilityStatus,
    #[serde(default = "default_source")]
    pub source: String,
    #[serde(default)]
    pub ics_uid: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub recurrence: Option<EventRecurrence>,
}

fn default_source() -> String {
    "manual".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Friend {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub is_self: bool,
    #[serde(default = "default_color")]
    pub color: String,
    #[serde(default = "default_emoji")]
    pub emoji: String,
    #[serde(default = "default_group")]
    pub group: String,
    #[serde(default)]
    pub work_label: String,
    #[serde(default)]
    pub note_path: Option<String>,
    #[serde(default)]
    pub contact: Option<String>,
    /// Friend's regular work timezone offset from UTC in minutes (None = owner's local timezone)
    #[serde(default)]
    pub tz_offset_minutes: Option<i16>,
    #[serde(default)]
    pub rules: Vec<ScheduleRule>,
    #[serde(default)]
    pub events: Vec<CalendarEvent>,
    #[serde(default)]
    pub ics_urls: Vec<String>,
    #[serde(default)]
    pub updated_at: i64,
}

fn default_color() -> String {
    "#7c3aed".to_string()
}

fn default_emoji() -> String {
    "👤".to_string()
}

fn default_group() -> String {
    "Друзья".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResolvedInterval {
    pub start_minute: u16,
    pub end_minute: u16,
    pub start_time: String,
    pub end_time: String,
    pub status: AvailabilityStatus,
    pub label: String,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FriendDaySchedule {
    pub friend_id: String,
    pub friend_name: String,
    #[serde(default)]
    pub is_self: bool,
    pub color: String,
    pub emoji: String,
    pub group: String,
    pub work_label: String,
    pub date: String,
    pub intervals: Vec<ResolvedInterval>,
    pub busy_minutes: u16,
    pub free_minutes: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FriendNowStatus {
    pub friend_id: String,
    pub name: String,
    #[serde(default)]
    pub is_self: bool,
    pub color: String,
    pub emoji: String,
    pub group: String,
    pub work_label: String,
    pub note_path: Option<String>,
    pub current_status: AvailabilityStatus,
    pub is_free_now: bool,
    pub current_label: String,
    pub status_until: Option<String>,
    pub next_change_in_minutes: Option<i64>,
    pub today_intervals: Vec<ResolvedInterval>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MutualFreeSlot {
    pub date: String,
    pub start_time: String,
    pub end_time: String,
    pub duration_minutes: u16,
}

#[derive(Debug, Clone, Deserialize)]
pub struct MutualQuery {
    pub friend_ids: Vec<String>,
    pub start_date: String,
    pub end_date: String,
    #[serde(default = "default_min_duration")]
    pub min_duration_minutes: u16,
    #[serde(default = "default_window_start")]
    pub window_start: String,
    #[serde(default = "default_window_end")]
    pub window_end: String,
}

fn default_min_duration() -> u16 {
    60
}

fn default_window_start() -> String {
    "09:00".to_string()
}

fn default_window_end() -> String {
    "23:00".to_string()
}

#[derive(Debug, Clone, Deserialize)]
pub struct ImportIcsRequest {
    pub friend_id: String,
    #[serde(default)]
    pub ics_content: Option<String>,
    #[serde(default)]
    pub ics_url: Option<String>,
    #[serde(default)]
    pub replace_ics_events: bool,
    #[serde(default = "default_horizon_days")]
    pub horizon_days: i64,
}

fn default_horizon_days() -> i64 {
    120
}
