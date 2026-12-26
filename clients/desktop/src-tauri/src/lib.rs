fn is_allowed_github_url(url: &str) -> bool {
    let valid_prefix = url.starts_with("https://github.com/dffdgdg/tempo/")
        || url.starts_with("https://github.com/dffdgdg/obsidian-rs/");
    valid_prefix
        && !url.chars().any(|c| c.is_whitespace() || c == '"' || c == '\'' || c.is_control())
}

fn is_allowed_installer_url(url: &str) -> bool {
    (url.starts_with("https://github.com/dffdgdg/tempo/releases/download/")
        || url.starts_with("https://github.com/dffdgdg/obsidian-rs/releases/download/"))
        && url.to_ascii_lowercase().ends_with(".exe")
        && !url.chars().any(|c| c.is_whitespace() || c == '"' || c == '\'' || c.is_control())
}

#[cfg(target_os = "windows")]
fn run_silent_download(url: String, dest: std::path::PathBuf) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Stdio;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let status = std::process::Command::new("curl.exe")
        .args(["-fSL", "--retry", "2", "--max-time", "180", "-o"])
        .arg(&dest)
        .arg(&url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .status()
        .map_err(|e| format!("curl.exe failed: {e}"))?;

    if !status.success() {
        let _ = std::fs::remove_file(&dest);
        return Err("Не удалось скачать установщик обновления".to_string());
    }

    let meta = std::fs::metadata(&dest).map_err(|e| e.to_string())?;
    if meta.len() < 500_000 {
        let _ = std::fs::remove_file(&dest);
        return Err("Скачанный файл обновления повреждён".to_string());
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn spawn_silent_installer_and_exit(app: tauri::AppHandle, installer_path: std::path::PathBuf) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Stdio;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let current_exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let script = "Start-Sleep -Seconds 1; $p = Start-Process -FilePath $env:TEMPO_UPD_EXE -ArgumentList '/S' -WindowStyle Hidden -Wait -PassThru; Remove-Item -LiteralPath $env:TEMPO_UPD_EXE -Force -ErrorAction SilentlyContinue; if ($p.ExitCode -eq 0 -and (Test-Path $env:TEMPO_APP_EXE)) { Start-Process -FilePath $env:TEMPO_APP_EXE }";

    std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", script])
        .env("TEMPO_UPD_EXE", &installer_path)
        .env("TEMPO_APP_EXE", &current_exe)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("Не удалось запустить обновление: {e}"))?;

    app.exit(0);
    Ok(())
}

#[tauri::command]
fn open_release_url(url: String) -> Result<(), String> {
    if !is_allowed_github_url(&url) {
        return Err("URL is not allowed".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", &url])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn download_desktop_update(url: String, version: String) -> Result<String, String> {
    if !is_allowed_installer_url(&url) {
        return Err("Update installer URL is not allowed".to_string());
    }
    let clean_ver: String = version
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '-' || *c == '_')
        .take(32)
        .collect();
    if clean_ver.is_empty() {
        return Err("Invalid update version".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        let dest = std::env::temp_dir().join(format!("Tempo-update-{clean_ver}.exe"));
        if let Ok(meta) = std::fs::metadata(&dest) {
            if meta.len() >= 500_000 {
                return Ok(dest.to_string_lossy().to_string());
            }
        }
        let dest_clone = dest.clone();
        tauri::async_runtime::spawn_blocking(move || run_silent_download(url, dest_clone))
            .await
            .map_err(|e| e.to_string())??;
        return Ok(dest.to_string_lossy().to_string());
    }

    #[cfg(not(target_os = "windows"))]
    {
        Err("Background silent update is only supported on Windows".to_string())
    }
}

#[tauri::command]
fn apply_desktop_update(app: tauri::AppHandle, path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let candidate = std::path::PathBuf::from(&path);
        let temp_dir = std::env::temp_dir();
        let file_name = candidate
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("");
        let in_temp = candidate.parent().map(|p| p == temp_dir.as_path()).unwrap_or(false);
        if !in_temp || !file_name.starts_with("Tempo-update-") || !file_name.to_ascii_lowercase().ends_with(".exe") {
            return Err("Installer path is not allowed".to_string());
        }
        let meta = std::fs::metadata(&candidate).map_err(|e| e.to_string())?;
        if meta.len() < 500_000 {
            return Err("Файл обновления не найден или повреждён".to_string());
        }
        return spawn_silent_installer_and_exit(app, candidate);
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, path);
        Err("In-place silent update is only supported on Windows".to_string())
    }
}

#[tauri::command]
async fn install_desktop_update(app: tauri::AppHandle, url: String) -> Result<(), String> {
    if !is_allowed_installer_url(&url) {
        return Err("Update installer URL is not allowed".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        let dest = std::env::temp_dir().join("Tempo-update-manual.exe");
        let dest_clone = dest.clone();
        tauri::async_runtime::spawn_blocking(move || run_silent_download(url, dest_clone))
            .await
            .map_err(|e| e.to_string())??;
        return spawn_silent_installer_and_exit(app, dest);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        Err("In-place silent update is only supported on Windows".to_string())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            open_release_url,
            download_desktop_update,
            apply_desktop_update,
            install_desktop_update
        ])
        .run(tauri::generate_context!())
        .expect("error while running Tempo Desktop");
}
