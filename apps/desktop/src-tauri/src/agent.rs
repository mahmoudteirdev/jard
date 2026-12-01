//! Tauri commands for the AI Agent: system command execution, project scaffolding,
//! directory inspection, and file organization.
//! All commands require explicit human confirmation in the UI before execution.

use std::fs;
use std::path::PathBuf;
use std::process::Command;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCommandOutput {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentDirEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
}

/// Executes a shell command (PowerShell on Windows) and returns stdout/stderr.
/// The UI MUST display the exact command and obtain user approval before calling this.
fn resolve_agent_path(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    let unquoted = if (trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() >= 2)
        || (trimmed.starts_with('\'') && trimmed.ends_with('\'') && trimmed.len() >= 2)
    {
        trimmed[1..trimmed.len() - 1].trim()
    } else {
        trimmed
    };

    let home = dirs_fallback();
    if unquoted.is_empty() {
        return home;
    }

    let home_str = home.to_string_lossy();
    let expanded = if unquoted == "~" {
        home_str.to_string()
    } else if let Some(rest) = unquoted.strip_prefix("~/").or_else(|| unquoted.strip_prefix("~\\")) {
        home.join(rest).to_string_lossy().to_string()
    } else {
        let mut s = unquoted.replace("$HOME", &home_str).replace("${HOME}", &home_str);
        // Case-insensitive replacement for %USERPROFILE% on Windows prompts
        let lower = s.to_ascii_lowercase();
        if let Some(idx) = lower.find("%userprofile%") {
            let mut rebuilt = String::with_capacity(s.len() + home_str.len());
            rebuilt.push_str(&s[..idx]);
            rebuilt.push_str(&home_str);
            rebuilt.push_str(&s[idx + "%userprofile%".len()..]);
            s = rebuilt;
        }
        s
    };

    let p = PathBuf::from(&expanded);
    if p.is_absolute() {
        p
    } else {
        home.join(p)
    }
}

/// Resolves `.` / `..` lexically and canonicalizes the deepest existing ancestor so
/// path traversal cannot bypass `Store::check` protected-path rules.
fn normalize_for_check(path: &std::path::Path) -> PathBuf {
    use std::path::Component;

    let mut clean = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                clean.pop();
            }
            c => clean.push(c.as_os_str()),
        }
    }

    let mut tail = Vec::new();
    let mut cursor: &std::path::Path = &clean;
    while !cursor.exists() {
        if let Some(name) = cursor.file_name() {
            tail.push(name.to_os_string());
        }
        match cursor.parent() {
            Some(p) if p != cursor => cursor = p,
            _ => break,
        }
    }

    let mut base = if cursor.exists() {
        fs::canonicalize(cursor).unwrap_or_else(|_| cursor.to_path_buf())
    } else {
        clean.clone()
    };

    #[cfg(target_os = "windows")]
    {
        let s = base.to_string_lossy();
        if let Some(stripped) = s.strip_prefix(r"\\?\") {
            base = PathBuf::from(stripped);
        }
    }

    for part in tail.into_iter().rev() {
        base.push(part);
    }
    base
}

fn truncate_utf8(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n... [output truncated]", text[..end].trim_end())
}

fn read_capped_pipe<R: std::io::Read + Send + 'static>(mut reader: R, cap_bytes: usize) -> std::thread::JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut collected = Vec::new();
        let mut buf = [0u8; 8192];
        loop {
            match std::io::Read::read(&mut reader, &mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if collected.len() < cap_bytes {
                        let remaining = cap_bytes - collected.len();
                        collected.extend_from_slice(&buf[..n.min(remaining)]);
                    }
                }
            }
        }
        collected
    })
}

#[tauri::command]
pub async fn run_agent_command(command: String) -> Result<AgentCommandOutput, String> {
    if command.trim().is_empty() {
        return Err("command cannot be empty".to_string());
    }

    tauri::async_runtime::spawn_blocking(move || {
        use std::process::Stdio;
        use std::time::{Duration, Instant};

        let work_dir = dirs_fallback();
        #[cfg(target_os = "windows")]
        let mut cmd = {
            let ps_script = format!(
                "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; \
                 [Console]::InputEncoding = [System.Text.Encoding]::UTF8; \
                 $OutputEncoding = [System.Text.Encoding]::UTF8; \
                 {command}"
            );
            let mut c = Command::new("powershell");
            c.args([
                "-NoLogo",
                "-NonInteractive",
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                &ps_script,
            ]);
            c
        };

        #[cfg(not(target_os = "windows"))]
        let mut cmd = {
            let mut c = Command::new("sh");
            c.args(["-c", &command]);
            c
        };

        crate::system::hidden(&mut cmd);
        if work_dir.exists() {
            cmd.current_dir(&work_dir);
        }
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("failed to spawn command: {e}"))?;

        const PIPE_READ_CAP: usize = 256 * 1024;
        const OUTPUT_CAP: usize = 64 * 1024;
        const TIMEOUT: Duration = Duration::from_secs(30);

        let stdout_handle = child.stdout.take().map(|r| read_capped_pipe(r, PIPE_READ_CAP));
        let stderr_handle = child.stderr.take().map(|r| read_capped_pipe(r, PIPE_READ_CAP));

        let start = Instant::now();
        let mut timed_out = false;
        let status = loop {
            match child.try_wait() {
                Ok(Some(st)) => break Some(st),
                Ok(None) => {
                    if start.elapsed() >= TIMEOUT {
                        timed_out = true;
                        let _ = child.kill();
                        let _ = child.wait();
                        break None;
                    }
                    std::thread::sleep(Duration::from_millis(25));
                }
                Err(e) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!("failed waiting on command: {e}"));
                }
            }
        };

        let raw_stdout = stdout_handle
            .and_then(|h| h.join().ok())
            .unwrap_or_default();
        let raw_stderr = stderr_handle
            .and_then(|h| h.join().ok())
            .unwrap_or_default();

        let stdout_lossy = String::from_utf8_lossy(&raw_stdout);
        let mut stderr_str = String::from_utf8_lossy(&raw_stderr).trim().to_string();
        if timed_out {
            if !stderr_str.is_empty() {
                stderr_str.push('\n');
            }
            stderr_str.push_str("Command timed out after 30 seconds and was terminated.");
        }

        let exit_code = status.and_then(|s| s.code()).unwrap_or(-1);
        Ok(AgentCommandOutput {
            exit_code,
            stdout: truncate_utf8(stdout_lossy.trim(), OUTPUT_CAP),
            stderr: truncate_utf8(&stderr_str, OUTPUT_CAP),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Creates or overwrites a file with the given content.
#[tauri::command]
pub async fn write_agent_file(
    store: tauri::State<'_, std::sync::Arc<jard_clean::Store>>,
    path: String,
    content: String,
) -> Result<(), String> {
    let store = std::sync::Arc::clone(&store);
    tauri::async_runtime::spawn_blocking(move || {
        let p = resolve_agent_path(&path);
        let norm = normalize_for_check(&p);
        if store.check(&norm).is_some() {
            return Err(format!("Protected path cannot be written by agent: {}", norm.display()));
        }
        if let Some(parent) = p.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("cannot create directory: {e}"))?;
        }
        fs::write(&p, content).map_err(|e| format!("cannot write file: {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Reads a file's content as text (capped at 128KB).
#[tauri::command]
pub async fn read_agent_file(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = resolve_agent_path(&path);
        let meta = fs::metadata(&p).map_err(|e| format!("file not found: {e}"))?;
        if !meta.is_file() {
            return Err("path is not a file".to_string());
        }
        if meta.len() > 256 * 1024 {
            return Err("file exceeds 256KB read limit".to_string());
        }
        let bytes = fs::read(&p).map_err(|e| format!("cannot read file: {e}"))?;
        if bytes.iter().take(2048).any(|&b| b == 0) {
            return Err("file appears to be binary; refusing text read".to_string());
        }
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Lists files and subfolders in a target directory.
#[tauri::command]
pub async fn list_agent_dir(path: String) -> Result<Vec<AgentDirEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target = resolve_agent_path(&path);
        if !target.exists() {
            return Err("path does not exist".to_string());
        }
        if !target.is_dir() {
            return Err("path is not a directory".to_string());
        }

        let mut entries = Vec::new();
        let rd = fs::read_dir(&target).map_err(|e| format!("failed reading directory: {e}"))?;

        for entry in rd.flatten().take(5000) {
            let p = entry.path();
            let name = p.file_name().unwrap_or_default().to_string_lossy().to_string();
            let is_dir = p.is_dir();
            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);

            entries.push(AgentDirEntry {
                name,
                path: p.to_string_lossy().to_string(),
                is_dir,
                size,
            });
        }

        entries.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
                .then_with(|| a.name.cmp(&b.name))
        });
        entries.truncate(200);
        Ok(entries)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Moves a file or folder from source to destination.
#[tauri::command]
pub async fn move_agent_file(
    store: tauri::State<'_, std::sync::Arc<jard_clean::Store>>,
    from: String,
    to: String,
) -> Result<(), String> {
    let store = std::sync::Arc::clone(&store);
    tauri::async_runtime::spawn_blocking(move || {
        let src = resolve_agent_path(&from);
        let dst = resolve_agent_path(&to);
        if !src.exists() {
            return Err("source does not exist".to_string());
        }
        let src_norm = normalize_for_check(&src);
        let dst_norm = normalize_for_check(&dst);
        if src_norm == dst_norm {
            return Err("source and destination resolve to the same path".to_string());
        }
        if store.check(&src_norm).is_some() {
            return Err(format!("Protected source path cannot be moved: {}", src_norm.display()));
        }
        if store.check(&dst_norm).is_some() {
            return Err(format!("Protected destination path cannot be written: {}", dst_norm.display()));
        }
        if dst.exists() {
            return Err(format!("Destination already exists; refusing to overwrite: {}", dst.display()));
        }
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("cannot create parent dir: {e}"))?;
        }
        match fs::rename(&src, &dst) {
            Ok(()) => Ok(()),
            Err(err) if src.is_file() => {
                // Fallback across volumes/drives for single files
                fs::copy(&src, &dst).map_err(|e| format!("failed moving file ({err}; copy fallback: {e})"))?;
                fs::remove_file(&src).map_err(|e| format!("copied file but failed removing source: {e}"))
            }
            Err(err) => Err(format!("failed moving file: {err}")),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Safely quarantines a file or folder (moving to 30-day Quarantine instead of permanent deletion).
#[tauri::command]
pub async fn quarantine_agent_path(
    store: tauri::State<'_, std::sync::Arc<jard_clean::Store>>,
    path: String,
) -> Result<crate::clean::BatchCleanResult, String> {
    let p = resolve_agent_path(&path);
    let norm = normalize_for_check(&p);
    if !p.exists() && !norm.exists() {
        return Err(format!("Path does not exist: {}", norm.display()));
    }
    if store.check(&norm).is_some() {
        return Err(format!("Protected path cannot be quarantined: {}", norm.display()));
    }
    let target = if norm.exists() { norm } else { p };
    crate::clean::quarantine_paths(store, vec![target]).await
}

/// Returns the user's home directory path so the agent has grounded environment context.
#[tauri::command]
pub fn agent_context() -> String {
    dirs_fallback().to_string_lossy().into_owned()
}

/// Resolves an external URL allowlisted for Agent / Settings UI help links.
#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://aistudio.google.com/")
        || trimmed == "https://aistudio.google.com"
        || trimmed.starts_with("https://github.com/mahmoudteirdev/jard"))
    {
        return Err("URL is outside the allowlisted destinations".to_string());
    }
    tauri_plugin_opener::open_url(trimmed, None::<&str>).map_err(|e| e.to_string())
}

/// Queries Google Gemini API directly via native HTTP client (bypassing browser CORS/WebView2 restrictions).
#[tauri::command]
pub async fn query_gemini_api(api_key: String, payload_json: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let clean_key = api_key.trim();
        if clean_key.is_empty() {
            return Err("مفتاح API غير موجود. يرجى إدخال مفتاح Gemini في الإعدادات.".to_string());
        }

        let models = [
            "gemini-3.5-flash",
            "gemini-3.5-flash-lite",
            "gemini-3-flash-preview",
            "gemini-3.8-flash",
            "gemini-flash-latest",
        ];

        let mut last_err = String::new();

        for model in models {
            let url = format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
            );

            let res = ureq::post(&url)
                .timeout(std::time::Duration::from_secs(20))
                .set("Content-Type", "application/json")
                .set("x-goog-api-key", clean_key)
                .send_string(&payload_json);

            match res {
                Ok(resp) => {
                    let text = resp.into_string().map_err(|e| e.to_string())?;
                    return Ok(text);
                }
                Err(ureq::Error::Status(code, resp)) => {
                    let err_body = resp.into_string().unwrap_or_default();
                    if err_body.contains("API_KEY_INVALID") || err_body.contains("PERMISSION_DENIED") {
                        return Err("مفتاح API غير صالح أو غير مفعّل في Google AI Studio.".to_string());
                    }
                    if matches!(code, 404 | 429 | 500 | 502 | 503 | 504) {
                        last_err = format!("Gemini {model} ({code}): {err_body}");
                        continue;
                    }
                    return Err(format!("خطأ من Gemini ({code}): {err_body}"));
                }
                Err(e) => {
                    last_err = format!("Gemini {model} network error: {e}");
                }
            }
        }

        Err(format!("تعذر الاتصال بخوادم Gemini: {last_err}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn dirs_fallback() -> PathBuf {
    #[cfg(target_os = "windows")]
    if let Ok(userprofile) = std::env::var("USERPROFILE") {
        if !userprofile.trim().is_empty() {
            return PathBuf::from(userprofile);
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        if !home.trim().is_empty() {
            return PathBuf::from(home);
        }
    }
    PathBuf::from(".")
}
