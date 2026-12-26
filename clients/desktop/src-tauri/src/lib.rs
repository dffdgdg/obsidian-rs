#[tauri::command]
fn open_release_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://github.com/dffdgdg/obsidian-rs/")
        || url.chars().any(|c| c.is_whitespace() || c == '"' || c == '\'')
    {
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![open_release_url])
        .run(tauri::generate_context!())
        .expect("error while running Obsidian RS Desktop");
}
