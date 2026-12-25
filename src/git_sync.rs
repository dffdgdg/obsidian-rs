use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug, Clone, Serialize)]
pub struct GitStatusInfo {
    pub git_available: bool,
    pub git_binary: Option<String>,
    pub is_repo: bool,
    pub branch: Option<String>,
    pub remote_url: Option<String>,
    pub changed_files: Vec<String>,
    pub ahead: i32,
    pub behind: i32,
    pub last_commit: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GitInitRequest {
    #[serde(default)]
    pub remote_url: Option<String>,
    #[serde(default)]
    pub branch: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GitSyncRequest {
    #[serde(default)]
    pub message: Option<String>,
    #[serde(default = "default_true")]
    pub pull: bool,
    #[serde(default = "default_true")]
    pub push: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize)]
pub struct GitActionResult {
    pub ok: bool,
    pub log: String,
    pub status: GitStatusInfo,
}

pub fn find_git_binary() -> Option<PathBuf> {
    if let Ok(out) = Command::new("git").arg("--version").output() {
        if out.status.success() {
            return Some(PathBuf::from("git"));
        }
    }

    #[cfg(windows)]
    {
        let standard = PathBuf::from(r"C:\Program Files\Git\cmd\git.exe");
        if standard.is_file() {
            return Some(standard);
        }
        if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
            let gh_desktop = PathBuf::from(local_app).join("GitHubDesktop");
            if let Ok(entries) = fs::read_dir(&gh_desktop) {
                let mut candidates: Vec<PathBuf> = entries
                    .flatten()
                    .map(|e| {
                        e.path()
                            .join("resources")
                            .join("app")
                            .join("git")
                            .join("cmd")
                            .join("git.exe")
                    })
                    .filter(|p| p.is_file())
                    .collect();
                candidates.sort();
                if let Some(latest) = candidates.pop() {
                    return Some(latest);
                }
            }
        }
    }

    None
}

fn run_git(git_bin: &Path, vault_root: &Path, args: &[&str]) -> AppResult<(bool, String)> {
    let output = Command::new(git_bin)
        .current_dir(vault_root)
        .args(args)
        .output()
        .map_err(|e| AppError::Internal(format!("Failed to execute git: {e}")))?;

    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    let combined = match (stdout.trim().is_empty(), stderr.trim().is_empty()) {
        (true, true) => String::new(),
        (false, true) => stdout.trim().to_string(),
        (true, false) => stderr.trim().to_string(),
        (false, false) => format!("{}\n{}", stdout.trim(), stderr.trim()),
    };
    Ok((output.status.success(), combined))
}

pub fn get_status(vault_root: &Path) -> GitStatusInfo {
    let Some(git_bin) = find_git_binary() else {
        return GitStatusInfo {
            git_available: false,
            git_binary: None,
            is_repo: false,
            branch: None,
            remote_url: None,
            changed_files: Vec::new(),
            ahead: 0,
            behind: 0,
            last_commit: None,
        };
    };

    let git_str = git_bin.to_string_lossy().to_string();
    let is_repo = vault_root.join(".git").exists()
        || run_git(&git_bin, vault_root, &["rev-parse", "--is-inside-work-tree"])
            .map(|(ok, _)| ok)
            .unwrap_or(false);

    if !is_repo {
        return GitStatusInfo {
            git_available: true,
            git_binary: Some(git_str),
            is_repo: false,
            branch: None,
            remote_url: None,
            changed_files: Vec::new(),
            ahead: 0,
            behind: 0,
            last_commit: None,
        };
    }

    let branch = run_git(&git_bin, vault_root, &["rev-parse", "--abbrev-ref", "HEAD"])
        .ok()
        .filter(|(ok, _)| *ok)
        .map(|(_, s)| s);

    let remote_url = run_git(&git_bin, vault_root, &["remote", "get-url", "origin"])
        .ok()
        .filter(|(ok, _)| *ok)
        .map(|(_, s)| s);

    let changed_files = run_git(&git_bin, vault_root, &["status", "--porcelain"])
        .ok()
        .filter(|(ok, _)| *ok)
        .map(|(_, s)| {
            s.lines()
                .map(|l| l.trim().to_string())
                .filter(|l| !l.is_empty())
                .collect()
        })
        .unwrap_or_default();

    let (ahead, behind) = run_git(
        &git_bin,
        vault_root,
        &["rev-list", "--left-right", "--count", "HEAD...@{upstream}"],
    )
    .ok()
    .filter(|(ok, _)| *ok)
    .and_then(|(_, s)| {
        let mut parts = s.split_whitespace();
        let a = parts.next()?.parse::<i32>().ok()?;
        let b = parts.next()?.parse::<i32>().ok()?;
        Some((a, b))
    })
    .unwrap_or((0, 0));

    let last_commit = run_git(&git_bin, vault_root, &["log", "-1", "--oneline"])
        .ok()
        .filter(|(ok, _)| *ok)
        .map(|(_, s)| s);

    GitStatusInfo {
        git_available: true,
        git_binary: Some(git_str),
        is_repo: true,
        branch,
        remote_url,
        changed_files,
        ahead,
        behind,
        last_commit,
    }
}

pub fn init_repo(vault_root: &Path, req: GitInitRequest) -> AppResult<GitActionResult> {
    let git_bin = find_git_binary()
        .ok_or_else(|| AppError::BadRequest("Git binary was not found on this machine".into()))?;

    let mut logs = Vec::new();
    let branch = req
        .branch
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("main");

    if !vault_root.join(".git").exists() {
        let (ok, out) = run_git(&git_bin, vault_root, &["init", "-b", branch])?;
        if !ok {
            let (ok2, out2) = run_git(&git_bin, vault_root, &["init"])?;
            if !ok2 {
                return Err(AppError::Internal(format!("git init failed: {out2}")));
            }
            logs.push(out2);
        } else {
            logs.push(out);
        }
    }

    let gitignore_path = vault_root.join(".gitignore");
    if !gitignore_path.exists() {
        fs::write(
            &gitignore_path,
            ".obsidian-rust/cache/\n.DS_Store\nThumbs.db\n",
        )?;
        logs.push("Created .gitignore".into());
    }

    if let Some(ref remote) = req.remote_url {
        let r = remote.trim();
        if !r.is_empty() {
            let (has_origin, _) = run_git(&git_bin, vault_root, &["remote", "get-url", "origin"])?;
            let args = if has_origin {
                vec!["remote", "set-url", "origin", r]
            } else {
                vec!["remote", "add", "origin", r]
            };
            let (ok, out) = run_git(&git_bin, vault_root, &args)?;
            if !ok {
                return Err(AppError::BadRequest(format!("git remote failed: {out}")));
            }
            logs.push(format!("Configured origin remote: {r}"));
        }
    }

    let status = get_status(vault_root);
    Ok(GitActionResult {
        ok: true,
        log: logs.join("\n"),
        status,
    })
}

pub fn sync_repo(vault_root: &Path, req: GitSyncRequest) -> AppResult<GitActionResult> {
    let git_bin = find_git_binary()
        .ok_or_else(|| AppError::BadRequest("Git binary was not found on this machine".into()))?;

    let status_before = get_status(vault_root);
    if !status_before.is_repo {
        return Err(AppError::BadRequest(
            "Vault is not a Git repository yet. Initialize Git first.".into(),
        ));
    }

    let mut logs = Vec::new();
    let mut all_ok = true;

    let (_, add_out) = run_git(&git_bin, vault_root, &["add", "-A"])?;
    if !add_out.is_empty() {
        logs.push(add_out);
    }

    let (has_staged, _) = run_git(&git_bin, vault_root, &["diff", "--cached", "--quiet"])?;
    // `diff --quiet` returns exit code 0 when there are NO differences, 1 when there ARE changes
    if !has_staged {
        let msg = req
            .message
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| {
                format!(
                    "Vault sync {}",
                    chrono::Local::now().format("%Y-%m-%d %H:%M")
                )
            });
        let (ok, out) = run_git(&git_bin, vault_root, &["commit", "-m", &msg])?;
        if !ok {
            all_ok = false;
        }
        if !out.is_empty() {
            logs.push(out);
        }
    } else {
        logs.push("Нет локальных изменений для коммита.".into());
    }

    let has_remote = status_before.remote_url.is_some();
    if has_remote && req.pull {
        let (ok, out) = run_git(&git_bin, vault_root, &["pull", "--rebase"])?;
        if !ok {
            all_ok = false;
        }
        if !out.is_empty() {
            logs.push(format!("pull: {out}"));
        }
    }

    if has_remote && req.push && all_ok {
        let branch = status_before.branch.as_deref().unwrap_or("main");
        let (ok, out) = run_git(&git_bin, vault_root, &["push", "-u", "origin", branch])?;
        if !ok {
            all_ok = false;
        }
        if !out.is_empty() {
            logs.push(format!("push: {out}"));
        }
    }

    let status = get_status(vault_root);
    Ok(GitActionResult {
        ok: all_ok,
        log: logs.join("\n"),
        status,
    })
}
