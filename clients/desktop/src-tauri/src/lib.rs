fn is_allowed_github_url(url: &str) -> bool {
    let valid_prefix = url.starts_with("https://github.com/dffdgdg/tempo/")
        || url.starts_with("https://github.com/dffdgdg/obsidian-rs/");
    valid_prefix
        && !url.chars().any(|c| c.is_whitespace() || c == '"' || c == '\'' || c.is_control())
}

#[tauri::command]
fn open_release_url(url: String) -> Result<(), String> {
    if !is_allowed_github_url(&url) {
        return Err("URL is not allowed".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", &url])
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
async fn install_desktop_update(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let valid_dl = (url.starts_with("https://github.com/dffdgdg/tempo/releases/download/")
        || url.starts_with("https://github.com/dffdgdg/obsidian-rs/releases/download/"))
        && url.to_ascii_lowercase().ends_with(".exe")
        && !url.chars().any(|c| c.is_whitespace() || c == '"' || c == '\'' || c.is_control());
    if !valid_dl {
        return Err("Update installer URL is not allowed".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        let installer_path = std::env::temp_dir().join("Tempo-update.exe");
        let dl_path = installer_path.clone();
        let dl_url = url.clone();

        let status = tauri::async_runtime::spawn_blocking(move || {
            std::process::Command::new("curl.exe")
                .args(["-fSL", "--retry", "2", "--max-time", "120", "-o"])
                .arg(&dl_path)
                .arg(&dl_url)
                .status()
                .map_err(|e| format!("curl.exe failed: {e}"))
        })
        .await
        .map_err(|e| e.to_string())??;

        if !status.success() {
            return Err("Не удалось скачать установщик обновления".to_string());
        }

        let meta = std::fs::metadata(&installer_path).map_err(|e| e.to_string())?;
        if meta.len() < 500_000 {
            let _ = std::fs::remove_file(&installer_path);
            return Err("Скачанный файл обновления повреждён".to_string());
        }

        let current_exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let script = "Start-Sleep -Seconds 1; $p = Start-Process -FilePath $env:TEMPO_UPD_EXE -ArgumentList '/S' -Wait -PassThru; if ($p.ExitCode -eq 0 -and (Test-Path $env:TEMPO_APP_EXE)) { Start-Process -FilePath $env:TEMPO_APP_EXE }";

        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", script])
            .env("TEMPO_UPD_EXE", &installer_path)
            .env("TEMPO_APP_EXE", &current_exe)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Не удалось запустить обновление: {e}"))?;

        app.exit(0);
        return Ok(());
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
        .invoke_handler(tauri::generate_handler![open_release_url, install_desktop_update])
        .run(tauri::generate_context!())
        .expect("error while running Tempo Desktop");
}
