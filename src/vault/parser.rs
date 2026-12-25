use crate::models::note::{HeadingInfo, NoteMeta};
use regex::Regex;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::sync::OnceLock;

static WIKILINK_RE: OnceLock<Regex> = OnceLock::new();
static TAG_RE: OnceLock<Regex> = OnceLock::new();
static HEADING_RE: OnceLock<Regex> = OnceLock::new();
static TASK_RE: OnceLock<Regex> = OnceLock::new();
static INLINE_CODE_RE: OnceLock<Regex> = OnceLock::new();

fn wikilink_re() -> &'static Regex {
    WIKILINK_RE.get_or_init(|| Regex::new(r"!?\[\[([^\[\]\n]+?)\]\]").unwrap())
}

fn tag_re() -> &'static Regex {
    // Matches #tag with Unicode letters/digits/underscore/slash/dash, preceded by start or whitespace/paren
    TAG_RE.get_or_init(|| {
        Regex::new(r"(?:^|[\s(\[,;])#([A-Za-zА-Яа-яЁё0-9_][A-Za-zА-Яа-яЁё0-9_/\-]*)").unwrap()
    })
}

fn heading_re() -> &'static Regex {
    HEADING_RE.get_or_init(|| Regex::new(r"^(#{1,6})\s+(.+?)\s*#*\s*$").unwrap())
}

fn task_re() -> &'static Regex {
    TASK_RE.get_or_init(|| Regex::new(r"^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s+").unwrap())
}

fn inline_code_re() -> &'static Regex {
    INLINE_CODE_RE.get_or_init(|| Regex::new(r"`[^`\n]+`").unwrap())
}

pub fn compute_hash(content: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(content.as_bytes());
    hex::encode(hasher.finalize())
}

/// Extract YAML-like frontmatter block from the start of a Markdown document.
/// Returns (properties map, line index where body begins).
pub fn parse_frontmatter(content: &str) -> (Map<String, Value>, usize) {
    let normalized = content.replace("\r\n", "\n");
    let lines: Vec<&str> = normalized.split('\n').collect();
    if lines.is_empty() || lines[0].trim() != "---" {
        return (Map::new(), 0);
    }

    let mut end_idx = None;
    for (idx, line) in lines.iter().enumerate().skip(1) {
        let trimmed = line.trim();
        if trimmed == "---" || trimmed == "..." {
            end_idx = Some(idx);
            break;
        }
    }

    let Some(end) = end_idx else {
        return (Map::new(), 0);
    };

    let mut props = Map::new();
    let mut current_list_key: Option<String> = None;
    let mut current_list_vals: Vec<Value> = Vec::new();

    for line in &lines[1..end] {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }

        if let Some(item_rest) = trimmed.strip_prefix("- ") {
            if current_list_key.is_some() {
                current_list_vals.push(parse_scalar(item_rest.trim()));
            }
            continue;
        }

        if let Some(key) = current_list_key.take() {
            props.insert(key, Value::Array(std::mem::take(&mut current_list_vals)));
        }

        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().trim_matches('"').trim_matches('\'').to_string();
            if key.is_empty() {
                continue;
            }
            let val_str = v.trim();
            if val_str.is_empty() {
                current_list_key = Some(key);
                current_list_vals.clear();
            } else if val_str.starts_with('[') && val_str.ends_with(']') {
                let inner = &val_str[1..val_str.len() - 1];
                let arr: Vec<Value> = inner
                    .split(',')
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .map(parse_scalar)
                    .collect();
                props.insert(key, Value::Array(arr));
            } else {
                props.insert(key, parse_scalar(val_str));
            }
        }
    }

    if let Some(key) = current_list_key.take() {
        props.insert(key, Value::Array(current_list_vals));
    }

    (props, end + 1)
}

fn parse_scalar(raw: &str) -> Value {
    let s = raw.trim();
    if (s.starts_with('"') && s.ends_with('"') && s.len() >= 2)
        || (s.starts_with('\'') && s.ends_with('\'') && s.len() >= 2)
    {
        return Value::String(s[1..s.len() - 1].to_string());
    }
    if s.eq_ignore_ascii_case("true") {
        return Value::Bool(true);
    }
    if s.eq_ignore_ascii_case("false") {
        return Value::Bool(false);
    }
    if let Ok(n) = s.parse::<i64>() {
        return Value::Number(n.into());
    }
    if let Ok(f) = s.parse::<f64>() {
        if let Some(num) = serde_json::Number::from_f64(f) {
            return Value::Number(num);
        }
    }
    Value::String(s.to_string())
}

fn extract_string_list(props: &Map<String, Value>, keys: &[&str]) -> Vec<String> {
    let mut out = Vec::new();
    for key in keys {
        if let Some(val) = props.get(*key) {
            match val {
                Value::String(s) => {
                    for part in s.split(',') {
                        let cleaned = part.trim().trim_start_matches('#').to_string();
                        if !cleaned.is_empty() {
                            out.push(cleaned);
                        }
                    }
                }
                Value::Array(arr) => {
                    for item in arr {
                        if let Some(s) = item.as_str() {
                            let cleaned = s.trim().trim_start_matches('#').to_string();
                            if !cleaned.is_empty() {
                                out.push(cleaned);
                            }
                        }
                    }
                }
                _ => {}
            }
        }
    }
    out
}

/// Extract target note name from inside `[[Target#Section|Alias]]`.
pub fn clean_wikilink_target(raw_inner: &str) -> String {
    let without_alias = raw_inner.split('|').next().unwrap_or(raw_inner);
    let without_heading = without_alias.split('#').next().unwrap_or(without_alias);
    without_heading.trim().replace('\\', "/")
}

pub fn parse_note(path: &str, content: &str, created_at: i64, updated_at: i64) -> NoteMeta {
    let folder = path
        .rsplit_once('/')
        .map(|(f, _)| f.to_string())
        .unwrap_or_default();

    let stem = path
        .rsplit_once('/')
        .map(|(_, file)| file)
        .unwrap_or(path)
        .strip_suffix(".md")
        .unwrap_or(path)
        .to_string();

    let (properties, body_start_line) = parse_frontmatter(content);

    let mut tag_set = BTreeSet::new();
    for t in extract_string_list(&properties, &["tags", "tag"]) {
        tag_set.insert(t);
    }
    let aliases = extract_string_list(&properties, &["aliases", "alias"]);

    let mut link_set = BTreeSet::new();
    let mut headings = Vec::new();
    let mut tasks_total = 0usize;
    let mut tasks_done = 0usize;
    let mut word_count = 0usize;

    let normalized = content.replace("\r\n", "\n");
    let mut in_fence = false;
    let mut fence_char = ' ';

    for (line_idx, line) in normalized.split('\n').enumerate() {
        if line_idx < body_start_line {
            continue;
        }
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            let ch = trimmed.chars().next().unwrap_or('`');
            if !in_fence {
                in_fence = true;
                fence_char = ch;
            } else if ch == fence_char {
                in_fence = false;
            }
            continue;
        }
        if in_fence {
            continue;
        }

        word_count += line.split_whitespace().count();

        if let Some(cap) = heading_re().captures(line) {
            let level = cap[1].len() as u8;
            let text = cap[2].trim().to_string();
            headings.push(HeadingInfo {
                level,
                text,
                line: line_idx + 1,
            });
        }

        if let Some(cap) = task_re().captures(line) {
            tasks_total += 1;
            if &cap[1] != " " {
                tasks_done += 1;
            }
        }

        let stripped = inline_code_re().replace_all(line, " ");
        for cap in wikilink_re().captures_iter(&stripped) {
            let target = clean_wikilink_target(&cap[1]);
            if !target.is_empty() {
                link_set.insert(target);
            }
        }
        for cap in tag_re().captures_iter(&stripped) {
            let tag = cap[1].to_string();
            // Skip pure numeric anchors like #123
            if !tag.chars().all(|c| c.is_ascii_digit()) {
                tag_set.insert(tag);
            }
        }
    }

    NoteMeta {
        path: path.to_string(),
        title: stem,
        folder,
        tags: tag_set.into_iter().collect(),
        aliases,
        links: link_set.into_iter().collect(),
        headings,
        tasks_total,
        tasks_done,
        word_count,
        properties,
        hash: compute_hash(content),
        updated_at,
        created_at,
    }
}

/// Find line numbers and snippets where `source_content` contains a wikilink resolving to `target_path`.
pub fn find_link_occurrences(
    source_content: &str,
    resolver: &dyn Fn(&str) -> Option<String>,
    target_path: &str,
) -> Vec<(usize, String)> {
    let (_, body_start) = parse_frontmatter(source_content);
    let normalized = source_content.replace("\r\n", "\n");
    let mut matches = Vec::new();
    let mut in_fence = false;

    for (idx, line) in normalized.split('\n').enumerate() {
        if idx < body_start {
            continue;
        }
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        let stripped = inline_code_re().replace_all(line, " ");
        let mut matched_line = false;
        for cap in wikilink_re().captures_iter(&stripped) {
            let raw_target = clean_wikilink_target(&cap[1]);
            if resolver(&raw_target).as_deref() == Some(target_path) {
                matched_line = true;
                break;
            }
        }
        if matched_line {
            let snippet = line.trim().chars().take(160).collect::<String>();
            matches.push((idx + 1, snippet));
        }
    }
    matches
}

/// Rewrite wikilinks in `content` when a note is renamed from `old_path` to `new_path`.
pub fn rewrite_wikilinks(content: &str, old_path: &str, new_path: &str) -> Option<String> {
    let old_stem = old_path
        .rsplit_once('/')
        .map(|(_, f)| f)
        .unwrap_or(old_path)
        .strip_suffix(".md")
        .unwrap_or(old_path);
    let new_stem = new_path
        .rsplit_once('/')
        .map(|(_, f)| f)
        .unwrap_or(new_path)
        .strip_suffix(".md")
        .unwrap_or(new_path);

    let old_no_ext = old_path.strip_suffix(".md").unwrap_or(old_path);
    let new_no_ext = new_path.strip_suffix(".md").unwrap_or(new_path);

    let mut changed = false;
    let replaced = wikilink_re().replace_all(content, |caps: &regex::Captures| {
        let full = &caps[0];
        let is_embed = full.starts_with('!');
        let inner = &caps[1];

        let (target_and_heading, alias_part) = match inner.split_once('|') {
            Some((l, a)) => (l, Some(a)),
            None => (inner, None),
        };
        let (target_part, heading_part) = match target_and_heading.split_once('#') {
            Some((t, h)) => (t.trim(), Some(h)),
            None => (target_and_heading.trim(), None),
        };

        let norm_target = target_part.replace('\\', "/");
        let norm_target_no_ext = norm_target.strip_suffix(".md").unwrap_or(&norm_target);

        let new_target = if norm_target_no_ext.eq_ignore_ascii_case(old_no_ext) {
            Some(if new_path.contains('/') {
                new_no_ext
            } else {
                new_stem
            })
        } else if norm_target_no_ext.eq_ignore_ascii_case(old_stem) {
            Some(if old_path.rsplit_once('/').map(|(d, _)| d) == new_path.rsplit_once('/').map(|(d, _)| d) {
                new_stem
            } else {
                new_no_ext
            })
        } else {
            None
        };

        if let Some(nt) = new_target {
            changed = true;
            let mut buf = String::new();
            if is_embed {
                buf.push('!');
            }
            buf.push_str("[[");
            buf.push_str(nt);
            if let Some(h) = heading_part {
                buf.push('#');
                buf.push_str(h);
            }
            if let Some(a) = alias_part {
                buf.push('|');
                buf.push_str(a);
            }
            buf.push_str("]]");
            buf
        } else {
            full.to_string()
        }
    });

    if changed {
        Some(replaced.into_owned())
    } else {
        None
    }
}
