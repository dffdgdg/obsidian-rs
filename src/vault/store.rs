use crate::error::{AppError, AppResult};
use crate::models::note::{
    BacklinkInfo, GraphData, GraphEdge, GraphNode, NoteDocument, NoteMeta, NoteVersionInfo,
    OutgoingLinkInfo, SearchHit, SyncBatchRequest, SyncBatchResponse, SyncConflictInfo, TrashItem,
    TreeNode,
};
use crate::vault::parser::{compute_hash, find_link_occurrences, parse_note, rewrite_wikilinks};
use chrono::Local;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::UNIX_EPOCH;
use tokio::sync::RwLock;
use walkdir::WalkDir;

#[derive(Debug, Clone)]
struct StoredNote {
    meta: NoteMeta,
    content: String,
    lower_title: String,
    lower_content: String,
}

#[derive(Debug, Default)]
struct VaultIndex {
    notes: HashMap<String, StoredNote>,
    folders: HashSet<String>,
    /// lowercase stem or path-without-ext or alias -> list of canonical note paths
    lookup: HashMap<String, Vec<String>>,
}

impl VaultIndex {
    fn rebuild_lookup(&mut self) {
        self.lookup.clear();
        let mut keys: Vec<String> = self.notes.keys().cloned().collect();
        keys.sort();
        for path in keys {
            if let Some(note) = self.notes.get(&path) {
                let no_ext = path.strip_suffix(".md").unwrap_or(&path).to_lowercase();
                self.lookup.entry(no_ext).or_default().push(path.clone());

                let stem = note.meta.title.to_lowercase();
                let entry = self.lookup.entry(stem).or_default();
                if !entry.contains(&path) {
                    entry.push(path.clone());
                }

                for alias in &note.meta.aliases {
                    let a = alias.to_lowercase();
                    let entry = self.lookup.entry(a).or_default();
                    if !entry.contains(&path) {
                        entry.push(path.clone());
                    }
                }
            }
        }
    }

    fn resolve_link(&self, raw_target: &str, from_folder: Option<&str>) -> Option<String> {
        let cleaned = raw_target
            .trim()
            .replace('\\', "/")
            .trim_start_matches("./")
            .trim_start_matches('/')
            .to_string();
        let no_ext = cleaned.strip_suffix(".md").unwrap_or(&cleaned).to_lowercase();
        if no_ext.is_empty() {
            return None;
        }

        // Exact path match first
        let exact = format!("{no_ext}.md");
        for p in self.notes.keys() {
            if p.to_lowercase() == exact {
                return Some(p.clone());
            }
        }

        // Same-folder relative preference
        if let Some(folder) = from_folder {
            if !folder.is_empty() {
                let rel = format!("{}/{}.md", folder.to_lowercase(), no_ext);
                for p in self.notes.keys() {
                    if p.to_lowercase() == rel {
                        return Some(p.clone());
                    }
                }
            }
        }

        self.lookup.get(&no_ext).and_then(|v| v.first().cloned())
    }
}

#[derive(Clone)]
pub struct VaultStore {
    root: PathBuf,
    index: Arc<RwLock<VaultIndex>>,
}

impl VaultStore {
    pub async fn new(root: PathBuf) -> AppResult<Self> {
        fs::create_dir_all(&root)?;
        fs::create_dir_all(root.join(".obsidian-rust"))?;
        fs::create_dir_all(root.join(".obsidian-rust").join("trash"))?;
        fs::create_dir_all(root.join(".obsidian-rust").join("history"))?;
        fs::create_dir_all(root.join("assets"))?;
        let store = Self {
            root,
            index: Arc::new(RwLock::new(VaultIndex::default())),
        };
        store.rescan().await?;
        Ok(store)
    }

    pub fn is_empty_vault(&self) -> bool {
        for entry in WalkDir::new(&self.root)
            .min_depth(1)
            .into_iter()
            .filter_entry(|e| !is_hidden_system_entry(e.file_name().to_string_lossy().as_ref()))
            .flatten()
        {
            if entry.file_type().is_file() {
                if let Some(ext) = entry.path().extension() {
                    if ext.eq_ignore_ascii_case("md") {
                        return false;
                    }
                }
            }
        }
        true
    }

    pub async fn seed_starter_notes(&self) -> AppResult<()> {
        let today = Local::now().format("%Y-%m-%d").to_string();
        let welcome = format!(
            r#"---
tags: [welcome, guide]
aliases: [Start, Главная]
created: {today}
---

# Добро пожаловать в Obsidian RS

Это ваше локальное хранилище заметок в чистых Markdown-файлах (`.md`) с поддержкой:

- **Двусторонних ссылок**: попробуйте перейти в [[Горячие клавиши и синтаксис]] или [[Daily/{today}|Сегодняшнюю заметку]]
- **Графа связей**: откройте вкладку **Граф**, чтобы увидеть связи между заметками и `#тегами`
- **Календаря друзей**: перейдите в **Календарь**, чтобы видеть кто из друзей сейчас свободен или на смене (5/2, 2/2, 1/3, `.ics`)
- **Оффлайн-режима и Git**: работайте с телефона и ПК, даже когда сервер выключен — PWA кэширует заметки локально!

> [!tip] Быстрый старт
> Нажмите `Ctrl+K` (или иконку поиска на телефоне), чтобы быстро переключиться на любую заметку, или откройте **Ежедневную заметку** в один клик.

## Задачи на сегодня
- [x] Запустить Obsidian RS на ПК
- [ ] Открыть веб-адрес с телефона и добавить на главный экран (PWA)
- [ ] Добавить графики работы знакомых и друзей в Календаре
"#
        );

        let syntax = r#"---
tags: [guide, markdown]
aliases: [Синтаксис, Help]
---

# Горячие клавиши и синтаксис

## Полезные сочетания (ПК)
- `Ctrl + S` — сохранить текущую заметку (плюс автосохранение)
- `Ctrl + K` — быстрый переключатель заметок
- `Ctrl + B` / `Ctrl + I` — жирный / курсив
- `[[` в редакторе — автодополнение ссылок на заметки
- `#` в редакторе — автодополнение тегов

## Связи и вложенность
Вернуться на [[Добро пожаловать|Главную страницу]].

> [!note] Формат хранения
> Все заметки хранятся как обычные `.md` файлы, а данные друзей — в `.obsidian-rust/friends/*.json`, поэтому хранилище можно синхронизировать через **Git**, **Syncthing**, **OneDrive** или **Google Drive** без конфликтов бинарных баз.
"#;

        let meeting_tpl = r#"---
tags: [meeting]
---

# Встреча — {{date}}

## Участники
- 

## Повестка
- 

## Итоги и задачи
- [ ] 
"#;

        let daily_tpl = r#"---
tags: [daily]
---

# {{date}}

## План на день
- [ ] 

## Заметки
"#;

        self.save_note("Добро пожаловать.md", &welcome, None).await?;
        self.save_note("База знаний/Горячие клавиши и синтаксис.md", syntax, None)
            .await?;
        self.save_note("Templates/Встреча.md", meeting_tpl, None)
            .await?;
        self.save_note("Templates/Ежедневная.md", daily_tpl, None)
            .await?;

        Ok(())
    }

    /// Normalize and validate a relative path inside the vault.
    pub fn sanitize_rel_path(raw: &str, require_md: bool) -> AppResult<String> {
        let replaced = raw.trim().replace('\\', "/");
        let trimmed = replaced.trim_start_matches('/');
        if trimmed.is_empty() {
            return Err(AppError::BadRequest("Path cannot be empty".into()));
        }

        let mut parts: Vec<String> = Vec::new();
        for comp in Path::new(trimmed).components() {
            match comp {
                Component::Normal(os) => {
                    let s = os.to_string_lossy().to_string();
                    if s == ".git" || s == ".obsidian-rust" {
                        return Err(AppError::BadRequest(
                            "Access to internal system folders is not allowed".into(),
                        ));
                    }
                    parts.push(s);
                }
                Component::CurDir => {}
                Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                    return Err(AppError::BadRequest("Invalid path traversal".into()));
                }
            }
        }

        if parts.is_empty() {
            return Err(AppError::BadRequest("Path cannot be empty".into()));
        }

        let mut rel = parts.join("/");
        if require_md && !rel.to_lowercase().ends_with(".md") {
            rel.push_str(".md");
        }
        Ok(rel)
    }

    fn abs_path(&self, rel: &str) -> PathBuf {
        let mut p = self.root.clone();
        for seg in rel.split('/') {
            p.push(seg);
        }
        p
    }

    pub async fn rescan(&self) -> AppResult<()> {
        let root = self.root.clone();
        let new_index = tokio::task::spawn_blocking(move || build_index_from_disk(&root))
            .await
            .map_err(|e| AppError::Internal(e.to_string()))??;
        let mut guard = self.index.write().await;
        *guard = new_index;
        Ok(())
    }

    pub async fn list_notes_meta(&self) -> Vec<NoteMeta> {
        let guard = self.index.read().await;
        let mut list: Vec<NoteMeta> = guard.notes.values().map(|n| n.meta.clone()).collect();
        list.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then(a.path.cmp(&b.path)));
        list
    }

    pub async fn list_all_notes_full(&self) -> Vec<NoteDocument> {
        let guard = self.index.read().await;
        let mut paths: Vec<String> = guard.notes.keys().cloned().collect();
        paths.sort();
        paths
            .into_iter()
            .filter_map(|p| build_note_document(&guard, &p))
            .collect()
    }

    pub async fn get_tree(&self) -> TreeNode {
        let guard = self.index.read().await;
        build_tree(&guard.notes, &guard.folders)
    }

    pub async fn get_note(&self, raw_path: &str) -> AppResult<NoteDocument> {
        let rel = Self::sanitize_rel_path(raw_path, true)?;
        let guard = self.index.read().await;
        build_note_document(&guard, &rel)
            .ok_or_else(|| AppError::NotFound(format!("Note '{rel}' not found")))
    }

    pub async fn save_note(
        &self,
        raw_path: &str,
        content: &str,
        base_hash: Option<&str>,
    ) -> AppResult<NoteDocument> {
        let rel = Self::sanitize_rel_path(raw_path, true)?;
        let abs = self.abs_path(&rel);

        if abs.exists() {
            if let Ok(existing_content) = fs::read_to_string(&abs) {
                let current_hash = compute_hash(&existing_content);
                let new_hash = compute_hash(content);
                if let Some(expected_hash) = base_hash {
                    if current_hash != expected_hash && current_hash != new_hash {
                        return Err(AppError::Conflict(format!(
                            "Note '{rel}' was modified externally since you loaded it"
                        )));
                    }
                }
                if current_hash != new_hash && !existing_content.trim().is_empty() {
                    let _ = self.save_history_snapshot(&rel, &existing_content, &current_hash);
                }
            }
        }

        if let Some(parent) = abs.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&abs, content.as_bytes())?;

        let (created_at, updated_at) = file_timestamps(&abs);
        let meta = parse_note(&rel, content, created_at, updated_at);
        let stored = StoredNote {
            lower_title: meta.title.to_lowercase(),
            lower_content: content.to_lowercase(),
            meta,
            content: content.to_string(),
        };

        let mut guard = self.index.write().await;
        if let Some((folder, _)) = rel.rsplit_once('/') {
            add_folder_ancestors(&mut guard.folders, folder);
        }
        guard.notes.insert(rel.clone(), stored);
        guard.rebuild_lookup();

        build_note_document(&guard, &rel)
            .ok_or_else(|| AppError::Internal("Failed to read back saved note".into()))
    }

    pub async fn delete_note(&self, raw_path: &str) -> AppResult<()> {
        let rel = Self::sanitize_rel_path(raw_path, true)?;
        let abs = self.abs_path(&rel);
        if abs.exists() {
            // Move into safe trash (.obsidian-rust/trash/) instead of permanent delete
            let content = fs::read_to_string(&abs).unwrap_or_default();
            let now_ms = chrono::Utc::now().timestamp_millis();
            let id = format!("{}_{}", now_ms, uuid::Uuid::new_v4().simple());
            let title = rel
                .rsplit_once('/')
                .map(|(_, f)| f)
                .unwrap_or(&rel)
                .strip_suffix(".md")
                .unwrap_or(&rel)
                .to_string();
            let item = TrashItem {
                id: id.clone(),
                original_path: rel.clone(),
                title,
                deleted_at: now_ms,
                preview: first_preview_snippet(&content),
                content,
            };
            let trash_dir = self.root.join(".obsidian-rust").join("trash");
            fs::create_dir_all(&trash_dir)?;
            let trash_file = trash_dir.join(format!("{id}.json"));
            fs::write(&trash_file, serde_json::to_string_pretty(&item)?.as_bytes())?;
            fs::remove_file(&abs)?;
        } else {
            return Err(AppError::NotFound(format!("Note '{rel}' not found")));
        }

        let mut guard = self.index.write().await;
        guard.notes.remove(&rel);
        guard.rebuild_lookup();
        Ok(())
    }

    fn history_dir_for(&self, rel: &str) -> PathBuf {
        let key = compute_hash(rel);
        self.root.join(".obsidian-rust").join("history").join(&key[..24])
    }

    fn save_history_snapshot(&self, rel: &str, prev_content: &str, prev_hash: &str) -> AppResult<()> {
        let dir = self.history_dir_for(rel);
        fs::create_dir_all(&dir)?;

        // Avoid duplicate consecutive snapshot if latest matches prev_hash
        let mut existing: Vec<PathBuf> = fs::read_dir(&dir)?
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|e| e == "md"))
            .collect();
        existing.sort();
        if let Some(latest) = existing.last() {
            if let Ok(latest_txt) = fs::read_to_string(latest) {
                if compute_hash(&latest_txt) == prev_hash {
                    return Ok(());
                }
            }
        }

        let now_ms = chrono::Utc::now().timestamp_millis();
        let snap_path = dir.join(format!("{now_ms}.md"));
        fs::write(&snap_path, prev_content.as_bytes())?;
        existing.push(snap_path);

        // Keep max 15 snapshots per note
        while existing.len() > 15 {
            let oldest = existing.remove(0);
            let _ = fs::remove_file(oldest);
        }
        Ok(())
    }

    pub fn list_history(&self, raw_path: &str) -> AppResult<Vec<NoteVersionInfo>> {
        let rel = Self::sanitize_rel_path(raw_path, true)?;
        let dir = self.history_dir_for(&rel);
        if !dir.exists() {
            return Ok(Vec::new());
        }
        let mut items = Vec::new();
        for entry in fs::read_dir(&dir)?.flatten() {
            let p = entry.path();
            if p.extension().is_some_and(|e| e == "md") {
                let Some(stem) = p.file_stem().and_then(|s| s.to_str()) else {
                    continue;
                };
                let created_at = stem.parse::<i64>().unwrap_or(0);
                if let Ok(content) = fs::read_to_string(&p) {
                    items.push(NoteVersionInfo {
                        id: stem.to_string(),
                        created_at,
                        size: content.len(),
                        preview: first_preview_snippet(&content),
                    });
                }
            }
        }
        items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        Ok(items)
    }

    pub fn get_history_content(&self, raw_path: &str, version_id: &str) -> AppResult<String> {
        let rel = Self::sanitize_rel_path(raw_path, true)?;
        let safe_id: String = version_id.chars().filter(|c| c.is_ascii_digit()).collect();
        if safe_id.is_empty() {
            return Err(AppError::BadRequest("Invalid version id".into()));
        }
        let snap = self.history_dir_for(&rel).join(format!("{safe_id}.md"));
        if !snap.is_file() {
            return Err(AppError::NotFound("History version not found".into()));
        }
        Ok(fs::read_to_string(snap)?)
    }

    pub async fn restore_history(&self, raw_path: &str, version_id: &str) -> AppResult<NoteDocument> {
        let content = self.get_history_content(raw_path, version_id)?;
        self.save_note(raw_path, &content, None).await
    }

    pub fn list_trash(&self) -> AppResult<Vec<TrashItem>> {
        let trash_dir = self.root.join(".obsidian-rust").join("trash");
        if !trash_dir.exists() {
            return Ok(Vec::new());
        }
        let mut items = Vec::new();
        for entry in fs::read_dir(&trash_dir)?.flatten() {
            let p = entry.path();
            if p.extension().is_some_and(|e| e == "json") {
                if let Ok(raw) = fs::read_to_string(&p) {
                    if let Ok(mut item) = serde_json::from_str::<TrashItem>(&raw) {
                        item.content.clear();
                        items.push(item);
                    }
                }
            }
        }
        items.sort_by(|a, b| b.deleted_at.cmp(&a.deleted_at));
        Ok(items)
    }

    pub async fn restore_trash(&self, id: &str) -> AppResult<NoteDocument> {
        let safe_id: String = id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
            .collect();
        let trash_file = self
            .root
            .join(".obsidian-rust")
            .join("trash")
            .join(format!("{safe_id}.json"));
        if !trash_file.is_file() {
            return Err(AppError::NotFound("Trash item not found".into()));
        }
        let raw = fs::read_to_string(&trash_file)?;
        let item: TrashItem = serde_json::from_str(&raw)?;
        let mut target_path = item.original_path.clone();
        if self.abs_path(&target_path).exists() {
            let stem = target_path.strip_suffix(".md").unwrap_or(&target_path);
            let stamp = Local::now().format("%Y%m%d_%H%M%S");
            target_path = format!("{stem} (restored {stamp}).md");
        }
        let doc = self.save_note(&target_path, &item.content, None).await?;
        let _ = fs::remove_file(&trash_file);
        Ok(doc)
    }

    pub fn delete_trash_item(&self, id: &str) -> AppResult<()> {
        let safe_id: String = id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
            .collect();
        let trash_file = self
            .root
            .join(".obsidian-rust")
            .join("trash")
            .join(format!("{safe_id}.json"));
        if trash_file.is_file() {
            fs::remove_file(trash_file)?;
        }
        Ok(())
    }

    pub fn empty_trash(&self) -> AppResult<usize> {
        let trash_dir = self.root.join(".obsidian-rust").join("trash");
        if !trash_dir.exists() {
            return Ok(0);
        }
        let mut count = 0;
        for entry in fs::read_dir(&trash_dir)?.flatten() {
            let p = entry.path();
            if p.extension().is_some_and(|e| e == "json") && fs::remove_file(&p).is_ok() {
                count += 1;
            }
        }
        Ok(count)
    }

    pub async fn create_folder(&self, raw_path: &str) -> AppResult<String> {
        let rel = Self::sanitize_rel_path(raw_path, false)?;
        let abs = self.abs_path(&rel);
        fs::create_dir_all(&abs)?;
        let mut guard = self.index.write().await;
        add_folder_ancestors(&mut guard.folders, &rel);
        Ok(rel)
    }

    pub async fn rename_note(
        &self,
        from_raw: &str,
        to_raw: &str,
        update_links: bool,
    ) -> AppResult<NoteDocument> {
        let from_rel = Self::sanitize_rel_path(from_raw, true)?;
        let to_rel = Self::sanitize_rel_path(to_raw, true)?;

        if from_rel == to_rel {
            return self.get_note(&from_rel).await;
        }

        let from_abs = self.abs_path(&from_rel);
        let to_abs = self.abs_path(&to_rel);
        if !from_abs.exists() {
            return Err(AppError::NotFound(format!("Note '{from_rel}' not found")));
        }
        if to_abs.exists() {
            return Err(AppError::Conflict(format!(
                "Destination '{to_rel}' already exists"
            )));
        }

        if let Some(parent) = to_abs.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::rename(&from_abs, &to_abs)?;

        if update_links {
            let paths: Vec<(String, String)> = {
                let guard = self.index.read().await;
                guard
                    .notes
                    .iter()
                    .filter(|(p, _)| *p != &from_rel)
                    .map(|(p, n)| (p.clone(), n.content.clone()))
                    .collect()
            };
            for (p, content) in paths {
                if let Some(updated) = rewrite_wikilinks(&content, &from_rel, &to_rel) {
                    let p_abs = self.abs_path(&p);
                    let _ = fs::write(&p_abs, updated.as_bytes());
                }
            }
        }

        self.rescan().await?;
        self.get_note(&to_rel).await
    }

    pub async fn open_or_create_daily(&self, date_str: Option<&str>) -> AppResult<NoteDocument> {
        let date = match date_str {
            Some(d) if !d.trim().is_empty() => d.trim().to_string(),
            _ => Local::now().format("%Y-%m-%d").to_string(),
        };
        let path = format!("Daily/{date}.md");
        if let Ok(doc) = self.get_note(&path).await {
            return Ok(doc);
        }

        // Check if Templates/Ежедневная.md or Templates/Daily.md exists
        let template_content = {
            let guard = self.index.read().await;
            guard
                .notes
                .get("Templates/Ежедневная.md")
                .or_else(|| guard.notes.get("Templates/Daily.md"))
                .map(|n| n.content.replace("{{date}}", &date))
        };

        let content = template_content.unwrap_or_else(|| {
            format!(
                "---\ntags: [daily]\ndate: {date}\n---\n\n# {date}\n\n## План на день\n- [ ] \n\n## Заметки\n"
            )
        });
        self.save_note(&path, &content, None).await
    }

    pub async fn search(&self, query: &str, tag_filter: Option<&str>) -> Vec<SearchHit> {
        let q = query.trim().to_lowercase();
        let tag_f = tag_filter.map(|t| t.trim().trim_start_matches('#').to_lowercase());
        let guard = self.index.read().await;

        let mut hits = Vec::new();
        for note in guard.notes.values() {
            if let Some(ref tf) = tag_f {
                if !tf.is_empty()
                    && !note
                        .meta
                        .tags
                        .iter()
                        .any(|t| t.to_lowercase() == *tf || t.to_lowercase().starts_with(&format!("{tf}/")))
                {
                    continue;
                }
            }

            if q.is_empty() {
                hits.push(SearchHit {
                    path: note.meta.path.clone(),
                    title: note.meta.title.clone(),
                    tags: note.meta.tags.clone(),
                    snippet: first_preview_snippet(&note.content),
                    score: 1,
                    match_line: None,
                });
                continue;
            }

            // Support tag:xyz inside query
            if let Some(tq) = q.strip_prefix("tag:") {
                let tq = tq.trim().trim_start_matches('#');
                if note.meta.tags.iter().any(|t| t.to_lowercase().contains(tq)) {
                    hits.push(SearchHit {
                        path: note.meta.path.clone(),
                        title: note.meta.title.clone(),
                        tags: note.meta.tags.clone(),
                        snippet: first_preview_snippet(&note.content),
                        score: 90,
                        match_line: None,
                    });
                }
                continue;
            }

            let mut score = 0u32;
            if note.lower_title == q {
                score += 200;
            } else if note.lower_title.contains(&q) {
                score += 100;
            }
            if note.meta.path.to_lowercase().contains(&q) {
                score += 40;
            }
            if note.meta.tags.iter().any(|t| t.to_lowercase().contains(&q)) {
                score += 60;
            }

            let mut match_line = None;
            let mut snippet = String::new();
            if note.lower_content.contains(&q) {
                score += 30;
                for (idx, line) in note.content.lines().enumerate() {
                    if line.to_lowercase().contains(&q) {
                        match_line = Some(idx + 1);
                        snippet = line.trim().chars().take(160).collect();
                        break;
                    }
                }
            }

            if score > 0 {
                if snippet.is_empty() {
                    snippet = first_preview_snippet(&note.content);
                }
                hits.push(SearchHit {
                    path: note.meta.path.clone(),
                    title: note.meta.title.clone(),
                    tags: note.meta.tags.clone(),
                    snippet,
                    score,
                    match_line,
                });
            }
        }

        hits.sort_by(|a, b| b.score.cmp(&a.score).then(a.title.cmp(&b.title)));
        hits.truncate(60);
        hits
    }

    pub async fn get_graph(&self, include_tags: bool) -> GraphData {
        let guard = self.index.read().await;
        let mut nodes_map: HashMap<String, GraphNode> = HashMap::new();
        let mut edges: Vec<GraphEdge> = Vec::new();
        let mut edge_seen: HashSet<(String, String, String)> = HashSet::new();

        for (path, note) in &guard.notes {
            let node_id = format!("note:{path}");
            nodes_map.insert(
                node_id.clone(),
                GraphNode {
                    id: node_id,
                    label: note.meta.title.clone(),
                    kind: "note".into(),
                    path: Some(path.clone()),
                    degree: 0,
                    group: if note.meta.folder.is_empty() {
                        "root".into()
                    } else {
                        note.meta.folder.split('/').next().unwrap_or("root").into()
                    },
                },
            );
        }

        for (path, note) in &guard.notes {
            let source_id = format!("note:{path}");
            for link in &note.meta.links {
                let target_id = if let Some(resolved) =
                    guard.resolve_link(link, Some(&note.meta.folder))
                {
                    format!("note:{resolved}")
                } else {
                    let ghost_id = format!("ghost:{}", link.to_lowercase());
                    nodes_map.entry(ghost_id.clone()).or_insert_with(|| GraphNode {
                        id: ghost_id.clone(),
                        label: link.clone(),
                        kind: "ghost".into(),
                        path: None,
                        degree: 0,
                        group: "ghost".into(),
                    });
                    ghost_id
                };

                if source_id != target_id {
                    let key = (source_id.clone(), target_id.clone(), "wikilink".to_string());
                    if edge_seen.insert(key) {
                        edges.push(GraphEdge {
                            source: source_id.clone(),
                            target: target_id,
                            kind: "wikilink".into(),
                        });
                    }
                }
            }

            if include_tags {
                for tag in &note.meta.tags {
                    let tag_id = format!("tag:{}", tag.to_lowercase());
                    nodes_map.entry(tag_id.clone()).or_insert_with(|| GraphNode {
                        id: tag_id.clone(),
                        label: format!("#{tag}"),
                        kind: "tag".into(),
                        path: None,
                        degree: 0,
                        group: "tag".into(),
                    });
                    let key = (source_id.clone(), tag_id.clone(), "tag".to_string());
                    if edge_seen.insert(key) {
                        edges.push(GraphEdge {
                            source: source_id.clone(),
                            target: tag_id,
                            kind: "tag".into(),
                        });
                    }
                }
            }
        }

        for edge in &edges {
            if let Some(n) = nodes_map.get_mut(&edge.source) {
                n.degree += 1;
            }
            if let Some(n) = nodes_map.get_mut(&edge.target) {
                n.degree += 1;
            }
        }

        let mut nodes: Vec<GraphNode> = nodes_map.into_values().collect();
        nodes.sort_by(|a, b| a.id.cmp(&b.id));
        GraphData { nodes, edges }
    }

    pub async fn list_tags(&self) -> Vec<(String, usize)> {
        let guard = self.index.read().await;
        let mut counts: BTreeMap<String, usize> = BTreeMap::new();
        for note in guard.notes.values() {
            for tag in &note.meta.tags {
                *counts.entry(tag.clone()).or_insert(0) += 1;
            }
        }
        let mut vec: Vec<(String, usize)> = counts.into_iter().collect();
        vec.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
        vec
    }

    pub async fn save_attachment(&self, filename: &str, bytes: &[u8]) -> AppResult<String> {
        let safe_name: String = filename
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let stamp = Local::now().format("%Y%m%d_%H%M%S");
        let rel = format!("assets/{stamp}_{safe_name}");
        let abs = self.abs_path(&rel);
        if let Some(parent) = abs.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&abs, bytes)?;
        Ok(rel)
    }

    pub fn read_attachment(&self, rel_raw: &str) -> AppResult<(PathBuf, Vec<u8>)> {
        let rel = Self::sanitize_rel_path(rel_raw, false)?;
        let abs = self.abs_path(&rel);
        if !abs.is_file() {
            return Err(AppError::NotFound(format!("Attachment '{rel}' not found")));
        }
        let bytes = fs::read(&abs)?;
        Ok((abs, bytes))
    }

    /// Apply offline edits from mobile/desktop PWA with conflict copy preservation.
    pub async fn sync_batch(&self, req: SyncBatchRequest) -> AppResult<SyncBatchResponse> {
        let mut applied = Vec::new();
        let mut deleted = Vec::new();
        let mut conflicts = Vec::new();

        for change in req.changes {
            let rel = match Self::sanitize_rel_path(&change.path, true) {
                Ok(r) => r,
                Err(_) => continue,
            };
            let abs = self.abs_path(&rel);

            if change.deleted {
                if abs.exists() {
                    let current = fs::read_to_string(&abs).unwrap_or_default();
                    let current_hash = compute_hash(&current);
                    if change.base_hash.as_deref() == Some(current_hash.as_str())
                        || change.base_hash.is_none()
                    {
                        let _ = fs::remove_file(&abs);
                        deleted.push(rel);
                    } else {
                        conflicts.push(SyncConflictInfo {
                            original_path: rel.clone(),
                            conflict_path: rel,
                            reason: "Deleted offline, but modified on server; kept server version"
                                .into(),
                        });
                    }
                }
                continue;
            }

            let Some(new_content) = change.content else {
                continue;
            };
            let new_hash = compute_hash(&new_content);

            if abs.exists() {
                let current = fs::read_to_string(&abs).unwrap_or_default();
                let current_hash = compute_hash(&current);
                if current_hash == new_hash {
                    applied.push(rel);
                    continue;
                }
                if let Some(ref base) = change.base_hash {
                    if *base != current_hash {
                        // Save conflict copy instead of overwriting!
                        let stamp = Local::now().format("%Y-%m-%d_%H-%M-%S");
                        let stem = rel.strip_suffix(".md").unwrap_or(&rel);
                        let conflict_rel = format!("{stem} (conflict {stamp}).md");
                        self.save_note(&conflict_rel, &new_content, None).await?;
                        conflicts.push(SyncConflictInfo {
                            original_path: rel,
                            conflict_path: conflict_rel,
                            reason: "Both offline and server versions changed".into(),
                        });
                        continue;
                    }
                }
            }

            self.save_note(&rel, &new_content, None).await?;
            applied.push(rel);
        }

        self.rescan().await?;
        let notes = self.list_all_notes_full().await;
        Ok(SyncBatchResponse {
            applied,
            deleted,
            conflicts,
            notes,
        })
    }
}

fn is_hidden_system_entry(name: &str) -> bool {
    name == ".git" || name == ".obsidian-rust" || name == "target" || name == "node_modules"
}

fn build_index_from_disk(root: &Path) -> AppResult<VaultIndex> {
    let mut idx = VaultIndex::default();

    for entry in WalkDir::new(root)
        .min_depth(1)
        .into_iter()
        .filter_entry(|e| !is_hidden_system_entry(e.file_name().to_string_lossy().as_ref()))
    {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };
        let Ok(rel_path) = entry.path().strip_prefix(root) else {
            continue;
        };
        let rel = rel_path.to_string_lossy().replace('\\', "/");
        if rel.is_empty() {
            continue;
        }

        if entry.file_type().is_dir() {
            if rel != "assets" {
                add_folder_ancestors(&mut idx.folders, &rel);
            }
            continue;
        }

        if entry.file_type().is_file()
            && entry
                .path()
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
        {
            if let Ok(content) = fs::read_to_string(entry.path()) {
                let (created_at, updated_at) = file_timestamps(entry.path());
                let meta = parse_note(&rel, &content, created_at, updated_at);
                if let Some((folder, _)) = rel.rsplit_once('/') {
                    add_folder_ancestors(&mut idx.folders, folder);
                }
                idx.notes.insert(
                    rel,
                    StoredNote {
                        lower_title: meta.title.to_lowercase(),
                        lower_content: content.to_lowercase(),
                        meta,
                        content,
                    },
                );
            }
        }
    }

    idx.rebuild_lookup();
    Ok(idx)
}

fn add_folder_ancestors(folders: &mut HashSet<String>, folder: &str) {
    let mut acc = String::new();
    for seg in folder.split('/').filter(|s| !s.is_empty()) {
        if !acc.is_empty() {
            acc.push('/');
        }
        acc.push_str(seg);
        folders.insert(acc.clone());
    }
}

fn file_timestamps(path: &Path) -> (i64, i64) {
    let Ok(md) = fs::metadata(path) else {
        let now = chrono::Utc::now().timestamp_millis();
        return (now, now);
    };
    let modified = md
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or_else(|| chrono::Utc::now().timestamp_millis());
    let created = md
        .created()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(modified);
    (created, modified)
}

fn build_note_document(idx: &VaultIndex, path: &str) -> Option<NoteDocument> {
    let note = idx.notes.get(path)?;

    let outgoing_links: Vec<OutgoingLinkInfo> = note
        .meta
        .links
        .iter()
        .map(|target| {
            let resolved = idx.resolve_link(target, Some(&note.meta.folder));
            OutgoingLinkInfo {
                target: target.clone(),
                exists: resolved.is_some(),
                resolved_path: resolved,
            }
        })
        .collect();

    let mut backlinks = Vec::new();
    let mut source_paths: Vec<&String> = idx.notes.keys().collect();
    source_paths.sort();

    for src_path in source_paths {
        if src_path == path {
            continue;
        }
        let src_note = &idx.notes[src_path];
        let resolver = |raw: &str| idx.resolve_link(raw, Some(&src_note.meta.folder));
        for (line, snippet) in find_link_occurrences(&src_note.content, &resolver, path) {
            backlinks.push(BacklinkInfo {
                source_path: src_path.clone(),
                source_title: src_note.meta.title.clone(),
                snippet,
                line,
            });
        }
    }

    Some(NoteDocument {
        meta: note.meta.clone(),
        content: note.content.clone(),
        backlinks,
        outgoing_links,
    })
}

fn build_tree(notes: &HashMap<String, StoredNote>, folders: &HashSet<String>) -> TreeNode {
    #[derive(Default)]
    struct TempNode {
        dirs: BTreeMap<String, TempNode>,
        files: BTreeMap<String, String>,
    }

    fn insert_dir<'a>(root: &'a mut TempNode, path: &str) -> &'a mut TempNode {
        let mut curr = root;
        for seg in path.split('/').filter(|s| !s.is_empty()) {
            curr = curr.dirs.entry(seg.to_string()).or_default();
        }
        curr
    }

    let mut root_temp = TempNode::default();
    for f in folders {
        insert_dir(&mut root_temp, f);
    }
    for path in notes.keys() {
        if let Some((dir, file)) = path.rsplit_once('/') {
            let d = insert_dir(&mut root_temp, dir);
            d.files.insert(file.to_string(), path.clone());
        } else {
            root_temp.files.insert(path.clone(), path.clone());
        }
    }

    fn to_tree_node(name: String, path: String, temp: TempNode) -> TreeNode {
        let mut children = Vec::new();
        for (d_name, sub) in temp.dirs {
            let sub_path = if path.is_empty() {
                d_name.clone()
            } else {
                format!("{path}/{d_name}")
            };
            children.push(to_tree_node(d_name, sub_path, sub));
        }
        for (f_name, full_path) in temp.files {
            children.push(TreeNode {
                name: f_name,
                path: full_path,
                is_dir: false,
                children: Vec::new(),
            });
        }
        TreeNode {
            name,
            path,
            is_dir: true,
            children,
        }
    }

    to_tree_node("Vault".into(), String::new(), root_temp)
}

fn first_preview_snippet(content: &str) -> String {
    let mut in_fm = false;
    for (idx, line) in content.lines().enumerate() {
        let t = line.trim();
        if idx == 0 && t == "---" {
            in_fm = true;
            continue;
        }
        if in_fm {
            if t == "---" || t == "..." {
                in_fm = false;
            }
            continue;
        }
        if !t.is_empty() && !t.starts_with('#') {
            return t.chars().take(140).collect();
        }
    }
    content.lines().next().unwrap_or("").chars().take(140).collect()
}
