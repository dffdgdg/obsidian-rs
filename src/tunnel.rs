use crate::error::{AppError, AppResult};
use qrcode::{render::svg, QrCode};
use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::RwLock;
use tracing::{info, warn};
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ShareMode {
    #[default]
    GuestCalendar,
    Pin,
    Open,
}

#[derive(Debug, Clone, Serialize)]
pub struct TunnelStatus {
    pub cloudflared_available: bool,
    pub cloudflared_binary: Option<String>,
    pub running: bool,
    pub public_url: Option<String>,
    pub qr_svg: String,
    pub share_mode: ShareMode,
    pub has_pin: bool,
    /// Only exposed to authenticated owner (never to guests)
    pub owner_pin: Option<String>,
    pub error: Option<String>,
    pub logs: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct StartTunnelRequest {
    #[serde(default)]
    pub share_mode: ShareMode,
    #[serde(default)]
    pub pin: Option<String>,
    #[serde(default)]
    pub tunnel_token: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateAccessRequest {
    pub share_mode: ShareMode,
    #[serde(default)]
    pub pin: Option<String>,
}

struct TunnelInner {
    running: bool,
    public_url: Option<String>,
    qr_svg: String,
    share_mode: ShareMode,
    pin: Option<String>,
    session_secret: String,
    error: Option<String>,
    logs: Vec<String>,
    child: Option<Child>,
}

#[derive(Clone)]
pub struct TunnelManager {
    inner: Arc<RwLock<TunnelInner>>,
    port: u16,
}

impl TunnelManager {
    pub fn new(port: u16, default_mode: ShareMode, initial_pin: Option<String>) -> Self {
        let mut clean_pin = initial_pin
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty());
        if default_mode == ShareMode::Pin && clean_pin.is_none() {
            clean_pin = Some(generate_pin());
        }
        Self {
            port,
            inner: Arc::new(RwLock::new(TunnelInner {
                running: false,
                public_url: None,
                qr_svg: String::new(),
                share_mode: default_mode,
                pin: clean_pin,
                session_secret: Uuid::new_v4().to_string(),
                error: None,
                logs: Vec::new(),
                child: None,
            })),
        }
    }

    pub fn find_cloudflared_binary() -> Option<PathBuf> {
        if let Ok(out) = std::process::Command::new("cloudflared")
            .arg("--version")
            .output()
        {
            if out.status.success() {
                return Some(PathBuf::from("cloudflared"));
            }
        }
        #[cfg(windows)]
        {
            for p in [
                r"C:\Program Files (x86)\cloudflared\cloudflared.exe",
                r"C:\Program Files\cloudflared\cloudflared.exe",
            ] {
                let pb = PathBuf::from(p);
                if pb.is_file() {
                    return Some(pb);
                }
            }
        }
        None
    }

    pub async fn status(&self, include_pin: bool) -> TunnelStatus {
        let bin = Self::find_cloudflared_binary();
        let guard = self.inner.read().await;
        TunnelStatus {
            cloudflared_available: bin.is_some(),
            cloudflared_binary: bin.map(|p| p.to_string_lossy().to_string()),
            running: guard.running,
            public_url: guard.public_url.clone(),
            qr_svg: guard.qr_svg.clone(),
            share_mode: guard.share_mode,
            has_pin: guard.pin.as_ref().is_some_and(|p| !p.is_empty()),
            owner_pin: if include_pin { guard.pin.clone() } else { None },
            error: guard.error.clone(),
            logs: guard.logs.clone(),
        }
    }

    pub async fn update_access(&self, req: UpdateAccessRequest) -> TunnelStatus {
        let mut guard = self.inner.write().await;
        guard.share_mode = req.share_mode;
        if let Some(p) = req.pin {
            let trimmed = p.trim().to_string();
            guard.pin = if trimmed.is_empty() { None } else { Some(trimmed) };
        }
        if matches!(guard.share_mode, ShareMode::Pin | ShareMode::GuestCalendar)
            && guard.pin.as_deref().unwrap_or("").is_empty()
        {
            guard.pin = Some(generate_pin());
        }
        guard.session_secret = Uuid::new_v4().to_string();
        drop(guard);
        self.status(true).await
    }

    pub async fn verify_pin_and_issue_token(&self, candidate: &str) -> Option<String> {
        let guard = self.inner.read().await;
        let expected = guard.pin.as_deref()?;
        if expected.is_empty() || candidate.trim() != expected {
            return None;
        }
        Some(compute_session_token(&guard.session_secret, expected))
    }

    pub async fn is_valid_token(&self, token: &str) -> bool {
        let guard = self.inner.read().await;
        let Some(ref pin) = guard.pin else {
            return false;
        };
        if pin.is_empty() {
            return false;
        }
        compute_session_token(&guard.session_secret, pin) == token
    }

    pub async fn share_mode(&self) -> ShareMode {
        self.inner.read().await.share_mode
    }

    pub async fn is_tunnel_running(&self) -> bool {
        self.inner.read().await.running
    }

    pub async fn has_pin(&self) -> bool {
        self.inner
            .read()
            .await
            .pin
            .as_ref()
            .is_some_and(|p| !p.is_empty())
    }

    pub async fn start(&self, req: StartTunnelRequest) -> AppResult<TunnelStatus> {
        let bin = Self::find_cloudflared_binary().ok_or_else(|| {
            AppError::BadRequest("cloudflared binary not found on this system".into())
        })?;

        self.stop().await;

        {
            let mut guard = self.inner.write().await;
            guard.share_mode = req.share_mode;
            if let Some(p) = req.pin {
                let t = p.trim().to_string();
                guard.pin = if t.is_empty() { None } else { Some(t) };
            }
            if matches!(guard.share_mode, ShareMode::Pin | ShareMode::GuestCalendar)
                && guard.pin.as_deref().unwrap_or("").is_empty()
            {
                guard.pin = Some(generate_pin());
            }
            guard.error = None;
            guard.public_url = None;
            guard.qr_svg.clear();
            guard.logs.clear();
        }

        let mut cmd = Command::new(&bin);
        if let Some(token) = req.tunnel_token.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            cmd.args(["tunnel", "--no-autoupdate", "run", "--token", token]);
        } else {
            let local_target = format!("http://127.0.0.1:{}", self.port);
            cmd.args(["tunnel", "--no-autoupdate", "--url", &local_target]);
        }

        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
        cmd.kill_on_drop(true);

        let mut child = cmd
            .spawn()
            .map_err(|e| AppError::Internal(format!("Failed to spawn cloudflared: {e}")))?;

        let stderr = child.stderr.take();
        let stdout = child.stdout.take();

        {
            let mut guard = self.inner.write().await;
            guard.running = true;
            guard.child = Some(child);
        }

        let url_re = Regex::new(r"https://[a-zA-Z0-9-]+\.trycloudflare\.com").unwrap();

        if let Some(err_stream) = stderr {
            let inner = self.inner.clone();
            let re = url_re.clone();
            tokio::spawn(async move {
                let mut reader = BufReader::new(err_stream).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    let mut guard = inner.write().await;
                    if guard.logs.len() > 40 {
                        guard.logs.remove(0);
                    }
                    guard.logs.push(line.clone());
                    if guard.public_url.is_none() {
                        if let Some(m) = re.find(&line) {
                            let url = m.as_str().to_string();
                            info!("Cloudflare Tunnel public URL: {}", url);
                            guard.qr_svg = make_qr_svg(&url);
                            guard.public_url = Some(url);
                        }
                    }
                }
            });
        }

        if let Some(out_stream) = stdout {
            let inner = self.inner.clone();
            let re = url_re;
            tokio::spawn(async move {
                let mut reader = BufReader::new(out_stream).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    let mut guard = inner.write().await;
                    if guard.logs.len() > 40 {
                        guard.logs.remove(0);
                    }
                    guard.logs.push(line.clone());
                    if guard.public_url.is_none() {
                        if let Some(m) = re.find(&line) {
                            let url = m.as_str().to_string();
                            info!("Cloudflare Tunnel public URL: {}", url);
                            guard.qr_svg = make_qr_svg(&url);
                            guard.public_url = Some(url);
                        }
                    }
                }
            });
        }

        // Wait briefly (up to ~6s) so quick tunnel URL is often ready in the immediate response
        for _ in 0..24 {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            let guard = self.inner.read().await;
            if guard.public_url.is_some() || !guard.running {
                break;
            }
        }

        Ok(self.status(true).await)
    }

    pub async fn stop(&self) -> TunnelStatus {
        let mut child_opt = {
            let mut guard = self.inner.write().await;
            guard.running = false;
            guard.public_url = None;
            guard.qr_svg.clear();
            guard.child.take()
        };
        if let Some(ref mut child) = child_opt {
            if let Err(e) = child.kill().await {
                warn!("Could not kill cloudflared process: {e}");
            }
        }
        self.status(true).await
    }
}

fn generate_pin() -> String {
    let raw = Uuid::new_v4().as_u128();
    format!("{:06}", (raw % 900_000) + 100_000)
}

fn compute_session_token(secret: &str, pin: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(secret.as_bytes());
    hasher.update(b":");
    hasher.update(pin.as_bytes());
    hex::encode(hasher.finalize())
}

pub fn make_qr_svg(url: &str) -> String {
    QrCode::new(url.as_bytes())
        .map(|code| {
            code.render::<svg::Color>()
                .min_dimensions(180, 180)
                .dark_color(svg::Color("#111827"))
                .light_color(svg::Color("#ffffff"))
                .build()
        })
        .unwrap_or_default()
}
