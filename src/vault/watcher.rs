use crate::vault::store::VaultStore;
use notify::{Config, Event, RecommendedWatcher, RecursiveMode, Watcher};
use std::path::PathBuf;
use std::time::Duration;
use tokio::sync::broadcast;
use tracing::{debug, warn};

#[derive(Debug, Clone)]
pub enum VaultEvent {
    NotesChanged,
    FriendsChanged,
}

pub fn start_watcher(
    vault_root: PathBuf,
    store: VaultStore,
    tx: broadcast::Sender<VaultEvent>,
    on_friends_change: tokio::sync::mpsc::UnboundedSender<()>,
) -> notify::Result<RecommendedWatcher> {
    let (evt_tx, mut evt_rx) = tokio::sync::mpsc::unbounded_channel::<Event>();

    let mut watcher = RecommendedWatcher::new(
        move |res: notify::Result<Event>| {
            if let Ok(event) = res {
                let _ = evt_tx.send(event);
            }
        },
        Config::default(),
    )?;

    watcher.watch(&vault_root, RecursiveMode::Recursive)?;

    tokio::spawn(async move {
        let mut pending_notes = false;
        let mut pending_friends = false;

        loop {
            if !pending_notes && !pending_friends {
                let Some(ev) = evt_rx.recv().await else {
                    break;
                };
                classify_event(&ev, &mut pending_notes, &mut pending_friends);
            }

            // Debounce rapid filesystem bursts (e.g. git pull / Syncthing)
            tokio::select! {
                Some(ev) = evt_rx.recv() => {
                    classify_event(&ev, &mut pending_notes, &mut pending_friends);
                }
                _ = tokio::time::sleep(Duration::from_millis(350)) => {
                    if pending_notes {
                        pending_notes = false;
                        if let Err(e) = store.rescan().await {
                            warn!("Vault rescan failed: {e}");
                        } else {
                            debug!("Vault rescanned after disk change");
                            let _ = tx.send(VaultEvent::NotesChanged);
                        }
                    }
                    if pending_friends {
                        pending_friends = false;
                        let _ = on_friends_change.send(());
                    }
                }
            }
        }
    });

    Ok(watcher)
}

fn classify_event(ev: &Event, notes: &mut bool, friends: &mut bool) {
    for p in &ev.paths {
        let s = p.to_string_lossy().replace('\\', "/");
        if s.contains("/.git/") || s.ends_with("/.git") || s.contains("/.obsidian-rust/cache/") {
            continue;
        }
        if s.contains("/.obsidian-rust/friends") {
            *friends = true;
            continue;
        }
        if s.ends_with(".md") || ev.kind.is_remove() || ev.kind.is_create() {
            *notes = true;
        }
    }
}
