use crate::calendar::store::FriendStore;
use crate::tunnel::TunnelManager;
use crate::vault::store::VaultStore;
use crate::vault::watcher::VaultEvent;
use std::path::PathBuf;
use tokio::sync::broadcast;

#[derive(Clone)]
pub struct AppState {
    pub vault: VaultStore,
    pub friends: FriendStore,
    pub tunnel: TunnelManager,
    pub events_tx: broadcast::Sender<VaultEvent>,
    pub vault_root: PathBuf,
    pub dev_web: bool,
    pub port: u16,
}
