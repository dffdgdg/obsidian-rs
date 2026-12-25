@echo off
chcp 65001 >nul
cd /d "%~dp0"
if exist "target\release\obsidian-rs.exe" (
    "target\release\obsidian-rs.exe" --open %*
) else (
    "%USERPROFILE%\.cargo\bin\cargo.exe" run --release --offline -- --open %*
)
pause
