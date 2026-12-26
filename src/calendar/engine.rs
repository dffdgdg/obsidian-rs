use crate::models::calendar::{
    AvailabilityStatus, CalendarEvent, EventRecurrence, Friend, FriendDaySchedule, FriendNowStatus,
    MutualFreeSlot, MutualQuery, RecurrenceFreq, ResolvedInterval, ScheduleRule, TimeRange,
};
use chrono::{Datelike, Duration, Local, NaiveDate, NaiveDateTime, NaiveTime, Timelike};

#[derive(Debug, Clone)]
struct RawSegment {
    start_min: u16,
    end_min: u16,
    status: AvailabilityStatus,
    label: String,
    source: String,
    is_event: bool,
}

pub fn parse_hhmm(s: &str) -> Option<u16> {
    let trimmed = s.trim();
    if trimmed == "24:00" {
        return Some(1440);
    }
    let (h_str, m_str) = trimmed.split_once(':')?;
    let h: u16 = h_str.parse().ok()?;
    let m: u16 = m_str.parse().ok()?;
    if h > 24 || (h == 24 && m > 0) || m >= 60 {
        return None;
    }
    Some(h * 60 + m)
}

pub fn format_hhmm(mins: u16) -> String {
    let clamped = mins.min(1440);
    if clamped == 1440 {
        return "24:00".to_string();
    }
    format!("{:02}:{:02}", clamped / 60, clamped % 60)
}

fn date_in_bounds(date: NaiveDate, from: &Option<String>, until: &Option<String>) -> bool {
    if let Some(ref f) = from {
        if let Ok(fd) = NaiveDate::parse_from_str(f.trim(), "%Y-%m-%d") {
            if date < fd {
                return false;
            }
        }
    }
    if let Some(ref u) = until {
        if let Ok(ud) = NaiveDate::parse_from_str(u.trim(), "%Y-%m-%d") {
            if date > ud {
                return false;
            }
        }
    }
    true
}

fn rule_ranges_for_date(rule: &ScheduleRule, date: NaiveDate) -> Vec<(TimeRange, String)> {
    match rule {
        ScheduleRule::Weekly {
            name,
            days,
            ranges,
            valid_from,
            valid_until,
        } => {
            if !date_in_bounds(date, valid_from, valid_until) {
                return Vec::new();
            }
            let iso_day = date.weekday().number_from_monday() as u8;
            if !days.contains(&iso_day) {
                return Vec::new();
            }
            ranges
                .iter()
                .cloned()
                .map(|mut r| {
                    if r.label.as_deref().unwrap_or("").is_empty() {
                        if let Some(ref n) = name {
                            if !n.is_empty() {
                                r.label = Some(n.clone());
                            }
                        }
                    }
                    (r, "weekly".to_string())
                })
                .collect()
        }
        ScheduleRule::Cycle {
            name,
            anchor_date,
            pattern,
            valid_from,
            valid_until,
        } => {
            if pattern.is_empty() || !date_in_bounds(date, valid_from, valid_until) {
                return Vec::new();
            }
            let Ok(anchor) = NaiveDate::parse_from_str(anchor_date.trim(), "%Y-%m-%d") else {
                return Vec::new();
            };
            let diff = date.signed_duration_since(anchor).num_days();
            let len = pattern.len() as i64;
            let idx = diff.rem_euclid(len) as usize;
            let tmpl = &pattern[idx];
            tmpl.ranges
                .iter()
                .cloned()
                .map(|mut r| {
                    if r.label.as_deref().unwrap_or("").is_empty() {
                        if !tmpl.label.is_empty() {
                            r.label = Some(tmpl.label.clone());
                        } else if let Some(ref n) = name {
                            if !n.is_empty() {
                                r.label = Some(n.clone());
                            }
                        }
                    }
                    (r, "cycle".to_string())
                })
                .collect()
        }
    }
}

fn collect_rule_segments_for_date_with_offset(
    friend: &Friend,
    date: NaiveDate,
    local_offset_minutes: i32,
    out: &mut Vec<RawSegment>,
) {
    let shift: i32 = match friend.tz_offset_minutes {
        Some(friend_off) => local_offset_minutes - (friend_off as i32),
        None => 0,
    };

    if shift == 0 {
        let prev_date = date - Duration::days(1);

        // 1) Spillover from previous day's midnight-crossing shifts (where end <= start)
        for rule in &friend.rules {
            for (range, source) in rule_ranges_for_date(rule, prev_date) {
                let Some(s) = parse_hhmm(&range.start) else {
                    continue;
                };
                let Some(e) = parse_hhmm(&range.end) else {
                    continue;
                };
                if e <= s && e > 0 {
                    out.push(RawSegment {
                        start_min: 0,
                        end_min: e,
                        status: range.status,
                        label: range.label.unwrap_or_else(|| "Смена".into()),
                        source,
                        is_event: false,
                    });
                }
            }
        }

        // 2) Current day's ranges
        for rule in &friend.rules {
            for (range, source) in rule_ranges_for_date(rule, date) {
                let Some(s) = parse_hhmm(&range.start) else {
                    continue;
                };
                let Some(e) = parse_hhmm(&range.end) else {
                    continue;
                };
                let end_today = if e <= s { 1440 } else { e };
                if end_today > s {
                    out.push(RawSegment {
                        start_min: s,
                        end_min: end_today,
                        status: range.status,
                        label: range.label.unwrap_or_else(|| "Работа".into()),
                        source,
                        is_event: false,
                    });
                }
            }
        }
        return;
    }

    // Cross-timezone projection: inspect neighboring origin dates and clip into [0, 1440)
    for d_offset in -2i32..=2i32 {
        let orig_date = date + Duration::days(d_offset as i64);
        let orig_base = d_offset * 1440;
        for rule in &friend.rules {
            for (range, source) in rule_ranges_for_date(rule, orig_date) {
                let Some(s) = parse_hhmm(&range.start) else {
                    continue;
                };
                let Some(e) = parse_hhmm(&range.end) else {
                    continue;
                };
                let end_rel = if e <= s { 1440 + (e as i32) } else { e as i32 };
                let local_start = orig_base + (s as i32) + shift;
                let local_end = orig_base + end_rel + shift;
                let clipped_s = local_start.max(0);
                let clipped_e = local_end.min(1440);
                if clipped_e > clipped_s {
                    out.push(RawSegment {
                        start_min: clipped_s as u16,
                        end_min: clipped_e as u16,
                        status: range.status,
                        label: range.label.unwrap_or_else(|| "Работа".into()),
                        source,
                        is_event: false,
                    });
                }
            }
        }
    }
}

fn parse_event_bounds(ev: &CalendarEvent) -> Option<(NaiveDateTime, NaiveDateTime)> {
    if ev.all_day {
        let s_date = NaiveDate::parse_from_str(ev.start.get(0..10)?, "%Y-%m-%d").ok()?;
        let e_date = NaiveDate::parse_from_str(ev.end.get(0..10)?, "%Y-%m-%d").ok()?;
        let s_dt = s_date.and_hms_opt(0, 0, 0)?;
        let e_dt = if e_date <= s_date {
            (s_date + Duration::days(1)).and_hms_opt(0, 0, 0)?
        } else {
            (e_date + Duration::days(1)).and_hms_opt(0, 0, 0)?
        };
        return Some((s_dt, e_dt));
    }

    let s_dt = parse_flexible_dt(&ev.start)?;
    let e_dt = parse_flexible_dt(&ev.end)?;
    if e_dt <= s_dt {
        None
    } else {
        Some((s_dt, e_dt))
    }
}

fn parse_flexible_dt(s: &str) -> Option<NaiveDateTime> {
    let trimmed = s.trim();
    if let Ok(dt) = NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%dT%H:%M:%S") {
        return Some(dt);
    }
    if let Ok(dt) = NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%dT%H:%M") {
        return Some(dt);
    }
    if let Ok(dt) = NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S") {
        return Some(dt);
    }
    if let Ok(dt) = NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M") {
        return Some(dt);
    }
    if let Ok(d) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
        return d.and_hms_opt(0, 0, 0);
    }
    None
}

fn last_day_of_month(year: i32, month: u32) -> u32 {
    let (ny, nm) = if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    NaiveDate::from_ymd_opt(ny, nm, 1)
        .and_then(|d| d.pred_opt())
        .map(|d| d.day())
        .unwrap_or(28)
}

fn event_occurs_on_date(
    origin_date: NaiveDate,
    cand_date: NaiveDate,
    rec: &EventRecurrence,
    until_date: Option<NaiveDate>,
) -> bool {
    if cand_date < origin_date {
        return false;
    }
    if let Some(u) = until_date {
        if cand_date > u {
            return false;
        }
    }
    let interval = rec.interval.max(1) as i64;
    match rec.freq {
        RecurrenceFreq::Daily => cand_date.signed_duration_since(origin_date).num_days() % interval == 0,
        RecurrenceFreq::Weekly => {
            cand_date.signed_duration_since(origin_date).num_days() % (7 * interval) == 0
        }
        RecurrenceFreq::Weekdays => {
            let iso = cand_date.weekday().number_from_monday();
            if !(1..=5).contains(&iso) {
                return false;
            }
            if interval == 1 {
                return true;
            }
            let orig_mon =
                origin_date - Duration::days(origin_date.weekday().num_days_from_monday() as i64);
            let cand_mon =
                cand_date - Duration::days(cand_date.weekday().num_days_from_monday() as i64);
            let weeks = cand_mon.signed_duration_since(orig_mon).num_days() / 7;
            weeks >= 0 && weeks % interval == 0
        }
        RecurrenceFreq::Monthly => {
            let months_diff = (cand_date.year() - origin_date.year()) * 12
                + (cand_date.month() as i32 - origin_date.month() as i32);
            if months_diff < 0 || (months_diff as i64) % interval != 0 {
                return false;
            }
            let target_day = origin_date
                .day()
                .min(last_day_of_month(cand_date.year(), cand_date.month()));
            cand_date.day() == target_day
        }
        RecurrenceFreq::Yearly => {
            let years_diff = cand_date.year() - origin_date.year();
            if years_diff < 0 || (years_diff as i64) % interval != 0 {
                return false;
            }
            if cand_date.month() != origin_date.month() {
                return false;
            }
            let target_day = origin_date
                .day()
                .min(last_day_of_month(cand_date.year(), cand_date.month()));
            cand_date.day() == target_day
        }
    }
}

fn push_clipped_event_segment(
    ev_start: NaiveDateTime,
    ev_end: NaiveDateTime,
    day_start: NaiveDateTime,
    day_end: NaiveDateTime,
    ev: &CalendarEvent,
    out: &mut Vec<RawSegment>,
) {
    if ev_end <= day_start || ev_start >= day_end {
        return;
    }
    let clipped_start = ev_start.max(day_start);
    let clipped_end = ev_end.min(day_end);
    let start_min = clipped_start.signed_duration_since(day_start).num_minutes() as u16;
    let end_min = clipped_end.signed_duration_since(day_start).num_minutes() as u16;
    if end_min > start_min {
        out.push(RawSegment {
            start_min,
            end_min,
            status: ev.status,
            label: ev.title.clone(),
            source: ev.source.clone(),
            is_event: true,
        });
    }
}

fn collect_event_segments_for_date(friend: &Friend, date: NaiveDate, out: &mut Vec<RawSegment>) {
    let day_start = date.and_hms_opt(0, 0, 0).unwrap();
    let day_end = (date + Duration::days(1)).and_hms_opt(0, 0, 0).unwrap();

    for ev in &friend.events {
        let Some((ev_start, ev_end)) = parse_event_bounds(ev) else {
            continue;
        };
        if let Some(ref rec) = ev.recurrence {
            let until_date = rec.until.as_deref().and_then(|u| {
                let s = u.trim();
                if s.len() < 10 {
                    return None;
                }
                NaiveDate::parse_from_str(&s[0..10], "%Y-%m-%d").ok()
            });
            let origin_date = ev_start.date();
            let dur = ev_end.signed_duration_since(ev_start);
            let span_days = (ev_end.date() - origin_date).num_days().clamp(0, 7);
            for back in 0..=span_days {
                let cand_date = date - Duration::days(back);
                if event_occurs_on_date(origin_date, cand_date, rec, until_date) {
                    let occ_start = cand_date.and_time(ev_start.time());
                    let occ_end = occ_start + dur;
                    push_clipped_event_segment(occ_start, occ_end, day_start, day_end, ev, out);
                }
            }
        } else {
            push_clipped_event_segment(ev_start, ev_end, day_start, day_end, ev, out);
        }
    }
}

/// Resolve flattened, non-overlapping intervals for a single friend on a specific date.
pub fn resolve_friend_day(friend: &Friend, date: NaiveDate) -> FriendDaySchedule {
    let local_offset_minutes = Local::now().offset().local_minus_utc() / 60;
    resolve_friend_day_with_local_offset(friend, date, local_offset_minutes)
}

/// Resolve schedule intervals for `friend` on `date` given an explicit owner UTC offset in minutes.
pub fn resolve_friend_day_with_local_offset(
    friend: &Friend,
    date: NaiveDate,
    local_offset_minutes: i32,
) -> FriendDaySchedule {
    let mut raw = Vec::new();
    collect_rule_segments_for_date_with_offset(friend, date, local_offset_minutes, &mut raw);
    collect_event_segments_for_date(friend, date, &mut raw);

    let intervals = flatten_segments(&raw);
    let busy_minutes: u16 = intervals
        .iter()
        .filter(|iv| iv.status != AvailabilityStatus::Free)
        .map(|iv| iv.end_minute - iv.start_minute)
        .sum();
    let free_minutes = 1440u16.saturating_sub(busy_minutes);

    FriendDaySchedule {
        friend_id: friend.id.clone(),
        friend_name: friend.name.clone(),
        is_self: friend.is_self,
        color: friend.color.clone(),
        emoji: friend.emoji.clone(),
        group: friend.group.clone(),
        work_label: friend.work_label.clone(),
        date: date.format("%Y-%m-%d").to_string(),
        intervals,
        busy_minutes,
        free_minutes,
    }
}

fn flatten_segments(raw: &[RawSegment]) -> Vec<ResolvedInterval> {
    if raw.is_empty() {
        return Vec::new();
    }

    let mut points = Vec::with_capacity(raw.len() * 2 + 2);
    points.push(0);
    points.push(1440);
    for seg in raw {
        points.push(seg.start_min.min(1440));
        points.push(seg.end_min.min(1440));
    }
    points.sort_unstable();
    points.dedup();

    let mut merged: Vec<ResolvedInterval> = Vec::new();
    for win in points.windows(2) {
        let s = win[0];
        let e = win[1];
        if e <= s {
            continue;
        }
        // Find highest-priority covering segment
        let best = raw
            .iter()
            .filter(|seg| seg.start_min <= s && seg.end_min >= e)
            .max_by_key(|seg| (seg.status.priority(), seg.is_event as u8));

        let Some(winner) = best else {
            continue;
        };

        if let Some(last) = merged.last_mut() {
            if last.end_minute == s
                && last.status == winner.status
                && last.label == winner.label
                && last.source == winner.source
            {
                last.end_minute = e;
                last.end_time = format_hhmm(e);
                continue;
            }
        }

        merged.push(ResolvedInterval {
            start_minute: s,
            end_minute: e,
            start_time: format_hhmm(s),
            end_time: format_hhmm(e),
            status: winner.status,
            label: winner.label.clone(),
            source: winner.source.clone(),
        });
    }

    merged
}

pub fn compute_now_statuses(friends: &[Friend]) -> Vec<FriendNowStatus> {
    let now = Local::now();
    let today = now.date_naive();
    let tomorrow = today + Duration::days(1);
    let now_min = (now.hour() * 60 + now.minute()) as u16;

    friends
        .iter()
        .map(|friend| {
            let day_sched = resolve_friend_day(friend, today);
            let tomorrow_sched = resolve_friend_day(friend, tomorrow);

            let active = day_sched
                .intervals
                .iter()
                .find(|iv| iv.start_minute <= now_min && now_min < iv.end_minute);

            let (current_status, current_label, is_free_now, status_until, next_change_in_minutes) =
                match active {
                    Some(iv) if iv.status != AvailabilityStatus::Free => {
                        // Look ahead if consecutive busy blocks continue past iv.end_minute
                        let mut busy_until = iv.end_minute;
                        for next_iv in &day_sched.intervals {
                            if next_iv.start_minute == busy_until
                                && next_iv.status != AvailabilityStatus::Free
                            {
                                busy_until = next_iv.end_minute;
                            }
                        }
                        let mut extra_tomorrow = 0u16;
                        if busy_until == 1440 {
                            for tm_iv in &tomorrow_sched.intervals {
                                if tm_iv.start_minute == extra_tomorrow
                                    && tm_iv.status != AvailabilityStatus::Free
                                {
                                    extra_tomorrow = tm_iv.end_minute;
                                } else {
                                    break;
                                }
                            }
                        }
                        let total_until = if busy_until == 1440 && extra_tomorrow > 0 {
                            format!("завтра {}", format_hhmm(extra_tomorrow))
                        } else {
                            format_hhmm(busy_until)
                        };
                        let diff = if busy_until == 1440 && extra_tomorrow > 0 {
                            (1440 - now_min + extra_tomorrow) as i64
                        } else {
                            (busy_until - now_min) as i64
                        };
                        (
                            iv.status,
                            iv.label.clone(),
                            false,
                            Some(total_until),
                            Some(diff),
                        )
                    }
                    opt_free => {
                        // Free now; find next non-free block today or tomorrow
                        let next_busy_today = day_sched
                            .intervals
                            .iter()
                            .find(|iv| iv.start_minute > now_min && iv.status != AvailabilityStatus::Free);
                        let label = opt_free
                            .map(|iv| iv.label.clone())
                            .unwrap_or_else(|| "Свободен".into());

                        if let Some(nb) = next_busy_today {
                            (
                                AvailabilityStatus::Free,
                                label,
                                true,
                                Some(nb.start_time.clone()),
                                Some((nb.start_minute - now_min) as i64),
                            )
                        } else if let Some(nb_tm) = tomorrow_sched
                            .intervals
                            .iter()
                            .find(|iv| iv.status != AvailabilityStatus::Free)
                        {
                            let diff = (1440 - now_min + nb_tm.start_minute) as i64;
                            (
                                AvailabilityStatus::Free,
                                label,
                                true,
                                Some(format!("завтра {}", nb_tm.start_time)),
                                Some(diff),
                            )
                        } else {
                            (AvailabilityStatus::Free, label, true, None, None)
                        }
                    }
                };

            FriendNowStatus {
                friend_id: friend.id.clone(),
                name: friend.name.clone(),
                is_self: friend.is_self,
                color: friend.color.clone(),
                emoji: friend.emoji.clone(),
                group: friend.group.clone(),
                work_label: friend.work_label.clone(),
                note_path: friend.note_path.clone(),
                current_status,
                is_free_now,
                current_label,
                status_until,
                next_change_in_minutes,
                today_intervals: day_sched.intervals,
            }
        })
        .collect()
}

pub fn find_mutual_free_slots(friends: &[Friend], query: &MutualQuery) -> Vec<MutualFreeSlot> {
    let Ok(start_d) = NaiveDate::parse_from_str(query.start_date.trim(), "%Y-%m-%d") else {
        return Vec::new();
    };
    let Ok(end_d) = NaiveDate::parse_from_str(query.end_date.trim(), "%Y-%m-%d") else {
        return Vec::new();
    };
    if end_d < start_d {
        return Vec::new();
    }

    let win_start = parse_hhmm(&query.window_start).unwrap_or(540); // 09:00
    let win_end = parse_hhmm(&query.window_end).unwrap_or(1380); // 23:00
    if win_end <= win_start {
        return Vec::new();
    }

    let selected: Vec<&Friend> = if query.friend_ids.is_empty() {
        friends.iter().collect()
    } else {
        friends
            .iter()
            .filter(|f| query.friend_ids.contains(&f.id))
            .collect()
    };
    if selected.is_empty() {
        return Vec::new();
    }

    let mut slots = Vec::new();
    let max_days = 90i64;
    let mut day = start_d;
    let mut count = 0i64;

    while day <= end_d && count < max_days {
        // Build combined busy intervals inside [win_start, win_end]
        let mut busy_spans: Vec<(u16, u16)> = Vec::new();
        for f in &selected {
            let sched = resolve_friend_day(f, day);
            for iv in sched.intervals {
                if iv.status == AvailabilityStatus::Free {
                    continue;
                }
                let s = iv.start_minute.max(win_start);
                let e = iv.end_minute.min(win_end);
                if e > s {
                    busy_spans.push((s, e));
                }
            }
        }

        busy_spans.sort_unstable();
        let mut merged_busy: Vec<(u16, u16)> = Vec::new();
        for (s, e) in busy_spans {
            if let Some(last) = merged_busy.last_mut() {
                if s <= last.1 {
                    last.1 = last.1.max(e);
                    continue;
                }
            }
            merged_busy.push((s, e));
        }

        // Complement within [win_start, win_end]
        let mut cursor = win_start;
        for (bs, be) in merged_busy {
            if bs > cursor {
                let dur = bs - cursor;
                if dur >= query.min_duration_minutes {
                    slots.push(MutualFreeSlot {
                        date: day.format("%Y-%m-%d").to_string(),
                        start_time: format_hhmm(cursor),
                        end_time: format_hhmm(bs),
                        duration_minutes: dur,
                    });
                }
            }
            cursor = cursor.max(be);
        }
        if cursor < win_end {
            let dur = win_end - cursor;
            if dur >= query.min_duration_minutes {
                slots.push(MutualFreeSlot {
                    date: day.format("%Y-%m-%d").to_string(),
                    start_time: format_hhmm(cursor),
                    end_time: format_hhmm(win_end),
                    duration_minutes: dur,
                });
            }
        }

        day += Duration::days(1);
        count += 1;
    }

    slots
}

/// Ensure NaiveTime is referenced cleanly if needed in tests
#[allow(dead_code)]
fn _unused_time_helper() -> NaiveTime {
    NaiveTime::from_hms_opt(0, 0, 0).unwrap()
}
