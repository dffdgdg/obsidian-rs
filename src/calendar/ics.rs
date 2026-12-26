use crate::calendar::engine::resolve_friend_day;
use crate::models::calendar::{AvailabilityStatus, CalendarEvent, Friend};
use chrono::{Datelike, Duration, Local, NaiveDate, NaiveDateTime, TimeZone, Utc, Weekday};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

#[derive(Default)]
struct RawVEvent {
    uid: Option<String>,
    summary: Option<String>,
    description: Option<String>,
    dtstart: Option<(String, HashMap<String, String>)>,
    dtend: Option<(String, HashMap<String, String>)>,
    rrule: Option<String>,
    exdates: Vec<NaiveDate>,
    status: Option<String>,
    transp: Option<String>,
}

/// Unfold RFC 5545 lines (CRLF/LF followed by space or tab)
fn unfold_ics(raw: &str) -> Vec<String> {
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let mut lines: Vec<String> = Vec::new();
    for line in normalized.split('\n') {
        if (line.starts_with(' ') || line.starts_with('\t')) && !lines.is_empty() {
            if let Some(last) = lines.last_mut() {
                last.push_str(&line[1..]);
            }
        } else {
            lines.push(line.to_string());
        }
    }
    lines
}

fn unescape_ics_text(s: &str) -> String {
    s.replace("\\n", "\n")
        .replace("\\N", "\n")
        .replace("\\,", ",")
        .replace("\\;", ";")
        .replace("\\\\", "\\")
}

#[derive(Debug, Clone)]
enum ParsedDt {
    AllDay(NaiveDate),
    DateTime(NaiveDateTime),
}

fn parse_ics_dt(val: &str, _params: &HashMap<String, String>) -> Option<ParsedDt> {
    let v = val.trim();
    if v.len() == 8 && v.chars().all(|c| c.is_ascii_digit()) {
        let d = NaiveDate::parse_from_str(v, "%Y%m%d").ok()?;
        return Some(ParsedDt::AllDay(d));
    }
    if v.ends_with('Z') && v.len() >= 16 {
        let clean = v.trim_end_matches('Z');
        if let Ok(utc_naive) = NaiveDateTime::parse_from_str(clean, "%Y%m%dT%H%M%S") {
            let local_dt = Utc.from_utc_datetime(&utc_naive).with_timezone(&Local);
            return Some(ParsedDt::DateTime(local_dt.naive_local()));
        }
    }
    if let Ok(dt) = NaiveDateTime::parse_from_str(v, "%Y%m%dT%H%M%S") {
        return Some(ParsedDt::DateTime(dt));
    }
    if let Ok(dt) = NaiveDateTime::parse_from_str(v, "%Y%m%dT%H%M") {
        return Some(ParsedDt::DateTime(dt));
    }
    None
}

fn parse_prop_line(line: &str) -> Option<(String, HashMap<String, String>, String)> {
    let (left, value) = line.split_once(':')?;
    let mut parts = left.split(';');
    let name = parts.next()?.trim().to_uppercase();
    let mut params = HashMap::new();
    for p in parts {
        if let Some((k, v)) = p.split_once('=') {
            params.insert(k.trim().to_uppercase(), v.trim().to_string());
        }
    }
    Some((name, params, value.to_string()))
}

fn parse_weekday_code(code: &str) -> Option<Weekday> {
    let clean: String = code.chars().filter(|c| c.is_ascii_alphabetic()).collect();
    match clean.as_str() {
        "MO" => Some(Weekday::Mon),
        "TU" => Some(Weekday::Tue),
        "WE" => Some(Weekday::Wed),
        "TH" => Some(Weekday::Thu),
        "FR" => Some(Weekday::Fri),
        "SA" => Some(Weekday::Sat),
        "SU" => Some(Weekday::Sun),
        _ => None,
    }
}

pub fn parse_ics_events(ics_text: &str, horizon_days: i64, source: &str) -> Vec<CalendarEvent> {
    let lines = unfold_ics(ics_text);
    let mut raw_events = Vec::new();
    let mut current: Option<RawVEvent> = None;

    for line in lines {
        let trimmed = line.trim();
        if trimmed.eq_ignore_ascii_case("BEGIN:VEVENT") {
            current = Some(RawVEvent::default());
            continue;
        }
        if trimmed.eq_ignore_ascii_case("END:VEVENT") {
            if let Some(ev) = current.take() {
                raw_events.push(ev);
            }
            continue;
        }
        let Some(ref mut ev) = current else {
            continue;
        };
        let Some((name, params, val)) = parse_prop_line(&line) else {
            continue;
        };
        match name.as_str() {
            "UID" => ev.uid = Some(val.trim().to_string()),
            "SUMMARY" => ev.summary = Some(unescape_ics_text(val.trim())),
            "DESCRIPTION" => ev.description = Some(unescape_ics_text(val.trim())),
            "DTSTART" => ev.dtstart = Some((val, params)),
            "DTEND" => ev.dtend = Some((val, params)),
            "RRULE" => ev.rrule = Some(val.trim().to_string()),
            "STATUS" => ev.status = Some(val.trim().to_uppercase()),
            "TRANSP" => ev.transp = Some(val.trim().to_uppercase()),
            "EXDATE" => {
                for part in val.split(',') {
                    if let Some(dt) = parse_ics_dt(part, &params) {
                        match dt {
                            ParsedDt::AllDay(d) => ev.exdates.push(d),
                            ParsedDt::DateTime(ndt) => ev.exdates.push(ndt.date()),
                        }
                    }
                }
            }
            _ => {}
        }
    }

    let today = Local::now().date_naive();
    let window_start = today - Duration::days(30);
    let window_end = today + Duration::days(horizon_days.max(30));

    let mut out = Vec::new();
    for raw in raw_events {
        if raw.status.as_deref() == Some("CANCELLED") {
            continue;
        }
        if raw.transp.as_deref() == Some("TRANSPARENT") {
            continue;
        }
        let Some((start_val, start_params)) = raw.dtstart else {
            continue;
        };
        let Some(start_parsed) = parse_ics_dt(&start_val, &start_params) else {
            continue;
        };
        let end_parsed = raw
            .dtend
            .and_then(|(v, p)| parse_ics_dt(&v, &p));

        let status = match raw.status.as_deref() {
            Some("TENTATIVE") => AvailabilityStatus::Tentative,
            _ => AvailabilityStatus::Busy,
        };
        let title = raw.summary.unwrap_or_else(|| "Событие (ICS)".into());
        let ex_set: HashSet<NaiveDate> = raw.exdates.into_iter().collect();

        match (start_parsed, end_parsed) {
            (ParsedDt::AllDay(s_date), end_opt) => {
                let dur_days = match end_opt {
                    Some(ParsedDt::AllDay(e_date)) if e_date > s_date => {
                        (e_date - s_date).num_days()
                    }
                    _ => 1,
                };

                let dates = if let Some(ref rrule) = raw.rrule {
                    expand_rrule_dates(s_date, rrule, window_start, window_end)
                } else {
                    vec![s_date]
                };

                for occ_date in dates {
                    if ex_set.contains(&occ_date) {
                        continue;
                    }
                    let incl_end = occ_date + Duration::days((dur_days - 1).max(0));
                    out.push(CalendarEvent {
                        id: Uuid::new_v4().to_string(),
                        title: title.clone(),
                        start: occ_date.format("%Y-%m-%d").to_string(),
                        end: incl_end.format("%Y-%m-%d").to_string(),
                        all_day: true,
                        status,
                        source: source.to_string(),
                        ics_uid: raw.uid.clone(),
                        notes: raw.description.clone(),
                        recurrence: None,
                    });
                }
            }
            (ParsedDt::DateTime(s_dt), end_opt) => {
                let dur = match end_opt {
                    Some(ParsedDt::DateTime(e_dt)) if e_dt > s_dt => e_dt - s_dt,
                    _ => Duration::hours(1),
                };
                let start_time = s_dt.time();
                let dates = if let Some(ref rrule) = raw.rrule {
                    expand_rrule_dates(s_dt.date(), rrule, window_start, window_end)
                } else {
                    vec![s_dt.date()]
                };

                for occ_date in dates {
                    if ex_set.contains(&occ_date) {
                        continue;
                    }
                    let occ_start = occ_date.and_time(start_time);
                    let occ_end = occ_start + dur;
                    out.push(CalendarEvent {
                        id: Uuid::new_v4().to_string(),
                        title: title.clone(),
                        start: occ_start.format("%Y-%m-%dT%H:%M").to_string(),
                        end: occ_end.format("%Y-%m-%dT%H:%M").to_string(),
                        all_day: false,
                        status,
                        source: source.to_string(),
                        ics_uid: raw.uid.clone(),
                        notes: raw.description.clone(),
                        recurrence: None,
                    });
                }
            }
        }
    }

    out
}

fn expand_rrule_dates(
    dtstart_date: NaiveDate,
    rrule: &str,
    window_start: NaiveDate,
    window_end: NaiveDate,
) -> Vec<NaiveDate> {
    let mut parts: HashMap<String, String> = HashMap::new();
    for item in rrule.split(';') {
        if let Some((k, v)) = item.split_once('=') {
            parts.insert(k.trim().to_uppercase(), v.trim().to_uppercase());
        }
    }

    let freq = parts.get("FREQ").map(String::as_str).unwrap_or("");
    let interval: i64 = parts
        .get("INTERVAL")
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(1)
        .max(1);
    let max_count: usize = parts
        .get("COUNT")
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(500);
    let until_date: Option<NaiveDate> = parts.get("UNTIL").and_then(|u| {
        let d_part = u.split('T').next()?;
        NaiveDate::parse_from_str(d_part, "%Y%m%d").ok()
    });

    let effective_end = match until_date {
        Some(u) if u < window_end => u,
        _ => window_end,
    };

    let byday: Vec<Weekday> = parts
        .get("BYDAY")
        .map(|s| s.split(',').filter_map(parse_weekday_code).collect())
        .unwrap_or_default();

    let mut result = Vec::new();
    let mut count = 0usize;

    match freq {
        "DAILY" => {
            let mut cur = dtstart_date;
            while cur <= effective_end && count < max_count {
                if cur >= window_start {
                    result.push(cur);
                }
                count += 1;
                cur += Duration::days(interval);
            }
        }
        "WEEKLY" => {
            let target_days = if byday.is_empty() {
                vec![dtstart_date.weekday()]
            } else {
                byday
            };
            let start_week_offset = dtstart_date.weekday().num_days_from_monday() as i64;
            let mut week_start = dtstart_date - Duration::days(start_week_offset);
            while week_start <= effective_end && count < max_count {
                for offset in 0..7i64 {
                    let cand = week_start + Duration::days(offset);
                    if cand < dtstart_date || cand > effective_end {
                        continue;
                    }
                    if target_days.contains(&cand.weekday()) {
                        if cand >= window_start {
                            result.push(cand);
                        }
                        count += 1;
                        if count >= max_count {
                            break;
                        }
                    }
                }
                week_start += Duration::days(7 * interval);
            }
        }
        "MONTHLY" => {
            let mut cur = dtstart_date;
            while cur <= effective_end && count < max_count {
                if cur >= window_start {
                    result.push(cur);
                }
                count += 1;
                cur = add_months(cur, interval as u32, dtstart_date.day());
            }
        }
        "YEARLY" => {
            let mut cur = dtstart_date;
            while cur <= effective_end && count < max_count {
                if cur >= window_start {
                    result.push(cur);
                }
                count += 1;
                cur = NaiveDate::from_ymd_opt(
                    cur.year() + interval as i32,
                    dtstart_date.month(),
                    dtstart_date.day(),
                )
                .unwrap_or(effective_end + Duration::days(1));
            }
        }
        _ => {
            if dtstart_date >= window_start && dtstart_date <= effective_end {
                result.push(dtstart_date);
            }
        }
    }

    result
}

fn add_months(d: NaiveDate, months: u32, target_day: u32) -> NaiveDate {
    let total_months = (d.year() * 12 + (d.month() as i32 - 1)) + months as i32;
    let new_year = total_months.div_euclid(12);
    let new_month = (total_months.rem_euclid(12) + 1) as u32;
    let mut day = target_day;
    while day > 28 {
        if let Some(nd) = NaiveDate::from_ymd_opt(new_year, new_month, day) {
            return nd;
        }
        day -= 1;
    }
    NaiveDate::from_ymd_opt(new_year, new_month, day).unwrap_or(d + Duration::days(30))
}

pub fn export_friend_ics(friend: &Friend, start: NaiveDate, end: NaiveDate) -> String {
    let mut out = String::new();
    out.push_str("BEGIN:VCALENDAR\r\n");
    out.push_str("VERSION:2.0\r\n");
    out.push_str("PRODID:-//Obsidian RS//Friends Availability Calendar//RU\r\n");
    out.push_str(&format!("X-WR-CALNAME:{}\r\n", escape_ics(&friend.name)));

    let mut cur = start;
    let mut days = 0;
    while cur <= end && days < 180 {
        let sched = resolve_friend_day(friend, cur);
        for (idx, iv) in sched.intervals.iter().enumerate() {
            if iv.status == AvailabilityStatus::Free {
                continue;
            }
            let s_dt = format!(
                "{}T{:02}{:02}00",
                cur.format("%Y%m%d"),
                iv.start_minute / 60,
                iv.start_minute % 60
            );
            let e_dt = if iv.end_minute == 1440 {
                let next = cur + Duration::days(1);
                format!("{}T000000", next.format("%Y%m%d"))
            } else {
                format!(
                    "{}T{:02}{:02}00",
                    cur.format("%Y%m%d"),
                    iv.end_minute / 60,
                    iv.end_minute % 60
                )
            };
            out.push_str("BEGIN:VEVENT\r\n");
            out.push_str(&format!(
                "UID:{}-{}-{}@obsidian-rs\r\n",
                friend.id,
                cur.format("%Y%m%d"),
                idx
            ));
            out.push_str(&format!("DTSTART:{s_dt}\r\n"));
            out.push_str(&format!("DTEND:{e_dt}\r\n"));
            out.push_str(&format!(
                "SUMMARY:{} — {}\r\n",
                escape_ics(&friend.name),
                escape_ics(&iv.label)
            ));
            out.push_str("END:VEVENT\r\n");
        }
        cur += Duration::days(1);
        days += 1;
    }

    out.push_str("END:VCALENDAR\r\n");
    out
}

fn escape_ics(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace(';', "\\;")
        .replace(',', "\\,")
        .replace('\n', "\\n")
}
