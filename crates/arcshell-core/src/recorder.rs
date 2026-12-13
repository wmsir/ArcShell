use crate::mcp_policy::redact_mcp_output_text;
use anyhow::{anyhow, Context, Result};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use uuid::Uuid;

const MAX_READ_CAST_BYTES: usize = 64 * 1024 * 1024;
const MAX_RECORDING_FILE_BYTES: u64 = 64 * 1024 * 1024;
const FLUSH_INTERVAL_MS: u128 = 250;
const FLUSH_PENDING_BYTES: usize = 16 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRecordingInfo {
    pub file_name: String,
    pub title: String,
    pub created_at: i64,
    pub size_bytes: u64,
    pub width: u32,
    pub height: u32,
}

struct ActiveRecording {
    file_name: String,
    writer: BufWriter<File>,
    started: Instant,
    last_flush: Instant,
    unflushed_bytes: usize,
    bytes_written: u64,
    utf8_pending: Vec<u8>,
}

/// Decodes valid UTF-8 prefix from `buf`, leaving any incomplete trailing multibyte
/// sequence (1..3 bytes) inside `buf` until the next chunk arrives.
fn drain_complete_utf8(buf: &mut Vec<u8>) -> String {
    let mut out = String::new();
    let mut offset = 0usize;
    while offset < buf.len() {
        match std::str::from_utf8(&buf[offset..]) {
            Ok(valid) => {
                out.push_str(valid);
                offset = buf.len();
                break;
            }
            Err(e) => {
                let valid_len = e.valid_up_to();
                if valid_len > 0 {
                    if let Ok(s) = std::str::from_utf8(&buf[offset..offset + valid_len]) {
                        out.push_str(s);
                    }
                    offset += valid_len;
                }
                if let Some(err_len) = e.error_len() {
                    out.push('\u{FFFD}');
                    offset += err_len;
                } else {
                    // Incomplete trailing multibyte UTF-8 sequence — keep in buffer for next chunk.
                    break;
                }
            }
        }
    }
    if offset > 0 {
        buf.drain(..offset);
    }
    out
}

pub struct SessionRecorderManager {
    recordings_dir: PathBuf,
    active: Arc<Mutex<HashMap<String, ActiveRecording>>>,
}

impl SessionRecorderManager {
    pub fn new(data_dir: &Path) -> Self {
        Self {
            recordings_dir: data_dir.join("recordings"),
            active: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn recordings_dir(&self) -> &Path {
        &self.recordings_dir
    }

    pub fn start_recording(
        &self,
        pane_id: &str,
        title: &str,
        cols: u32,
        rows: u32,
    ) -> Result<String> {
        fs::create_dir_all(&self.recordings_dir)?;
        let now = Utc::now();
        let safe_title: String = title
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                    c
                } else {
                    '_'
                }
            })
            .take(40)
            .collect();
        let slug = if safe_title.is_empty() {
            "session".to_string()
        } else {
            safe_title
        };
        let short_id = &Uuid::new_v4().simple().to_string()[..6];
        let file_name = format!("{}_{}_{}.cast", now.format("%Y%m%d-%H%M%S"), slug, short_id);
        let path = self.recordings_dir.join(&file_name);

        let file = OpenOptions::new()
            .create(true)
            .truncate(true)
            .write(true)
            .open(&path)
            .with_context(|| format!("failed creating recording file {}", path.display()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
        }

        let mut writer = BufWriter::new(file);
        let header = json!({
            "version": 2,
            "width": cols.max(20),
            "height": rows.max(5),
            "timestamp": now.timestamp(),
            "title": title,
            "env": { "TERM": "xterm-256color" }
        });
        let header_line = format!("{header}\n");
        writer.write_all(header_line.as_bytes())?;
        writer.flush()?;

        if let Ok(mut guard) = self.active.lock() {
            guard.insert(
                pane_id.to_string(),
                ActiveRecording {
                    file_name: file_name.clone(),
                    writer,
                    started: Instant::now(),
                    last_flush: Instant::now(),
                    unflushed_bytes: 0,
                    bytes_written: header_line.len() as u64,
                    utf8_pending: Vec::with_capacity(8),
                },
            );
        }
        Ok(file_name)
    }

    pub fn record_output(&self, pane_id: &str, raw_bytes: &[u8]) {
        if raw_bytes.is_empty() {
            return;
        }
        let Ok(mut guard) = self.active.lock() else {
            return;
        };
        let Some(rec) = guard.get_mut(pane_id) else {
            return;
        };
        if rec.bytes_written >= MAX_RECORDING_FILE_BYTES {
            return;
        }
        rec.utf8_pending.extend_from_slice(raw_bytes);
        let text = drain_complete_utf8(&mut rec.utf8_pending);
        if text.is_empty() {
            return;
        }
        let elapsed = (rec.started.elapsed().as_secs_f64() * 1000.0).round() / 1000.0;
        let redacted = redact_mcp_output_text(&text);
        let line = format!("{}\n", json!([elapsed, "o", redacted]));
        if rec.writer.write_all(line.as_bytes()).is_ok() {
            rec.bytes_written += line.len() as u64;
            rec.unflushed_bytes += line.len();
            if rec.unflushed_bytes >= FLUSH_PENDING_BYTES
                || rec.last_flush.elapsed().as_millis() >= FLUSH_INTERVAL_MS
            {
                let _ = rec.writer.flush();
                rec.unflushed_bytes = 0;
                rec.last_flush = Instant::now();
            }
        }
    }

    pub fn record_input(&self, pane_id: &str, text: &str) {
        if text.is_empty() {
            return;
        }
        let Ok(mut guard) = self.active.lock() else {
            return;
        };
        let Some(rec) = guard.get_mut(pane_id) else {
            return;
        };
        if rec.bytes_written >= MAX_RECORDING_FILE_BYTES {
            return;
        }
        let elapsed = (rec.started.elapsed().as_secs_f64() * 1000.0).round() / 1000.0;
        let redacted = redact_mcp_output_text(text);
        let line = format!("{}\n", json!([elapsed, "i", redacted]));
        if rec.writer.write_all(line.as_bytes()).is_ok() {
            rec.bytes_written += line.len() as u64;
            rec.unflushed_bytes += line.len();
            if rec.unflushed_bytes >= FLUSH_PENDING_BYTES
                || rec.last_flush.elapsed().as_millis() >= FLUSH_INTERVAL_MS
            {
                let _ = rec.writer.flush();
                rec.unflushed_bytes = 0;
                rec.last_flush = Instant::now();
            }
        }
    }

    pub fn record_resize(&self, pane_id: &str, cols: u32, rows: u32) {
        let Ok(mut guard) = self.active.lock() else {
            return;
        };
        let Some(rec) = guard.get_mut(pane_id) else {
            return;
        };
        if rec.bytes_written >= MAX_RECORDING_FILE_BYTES {
            return;
        }
        let elapsed = (rec.started.elapsed().as_secs_f64() * 1000.0).round() / 1000.0;
        let dim = format!("{}x{}", cols.max(20), rows.max(5));
        let line = format!("{}\n", json!([elapsed, "r", dim]));
        if rec.writer.write_all(line.as_bytes()).is_ok() {
            rec.bytes_written += line.len() as u64;
            rec.unflushed_bytes += line.len();
        }
    }

    pub fn flush_all(&self) {
        if let Ok(mut guard) = self.active.lock() {
            for rec in guard.values_mut() {
                if !rec.utf8_pending.is_empty() {
                    let rem = String::from_utf8_lossy(&rec.utf8_pending).into_owned();
                    rec.utf8_pending.clear();
                    let elapsed = (rec.started.elapsed().as_secs_f64() * 1000.0).round() / 1000.0;
                    let line = format!("{}\n", json!([elapsed, "o", redact_mcp_output_text(&rem)]));
                    let _ = rec.writer.write_all(line.as_bytes());
                }
                let _ = rec.writer.flush();
                rec.unflushed_bytes = 0;
            }
        }
    }

    pub fn stop_recording(&self, pane_id: &str) -> Option<String> {
        let mut guard = self.active.lock().ok()?;
        let mut rec = guard.remove(pane_id)?;
        if !rec.utf8_pending.is_empty() {
            let rem = String::from_utf8_lossy(&rec.utf8_pending).into_owned();
            rec.utf8_pending.clear();
            let elapsed = (rec.started.elapsed().as_secs_f64() * 1000.0).round() / 1000.0;
            let line = format!("{}\n", json!([elapsed, "o", redact_mcp_output_text(&rem)]));
            let _ = rec.writer.write_all(line.as_bytes());
        }
        let _ = rec.writer.flush();
        Some(rec.file_name)
    }

    pub fn is_recording(&self, pane_id: &str) -> bool {
        self.active
            .lock()
            .ok()
            .is_some_and(|g| g.contains_key(pane_id))
    }

    pub fn list_recordings(&self) -> Result<Vec<SessionRecordingInfo>> {
        if !self.recordings_dir.is_dir() {
            return Ok(Vec::new());
        }
        let mut out = Vec::new();
        for entry in fs::read_dir(&self.recordings_dir)? {
            let entry = entry?;
            let path = entry.path();
            if !path.is_file() || path.extension().and_then(|s| s.to_str()) != Some("cast") {
                continue;
            }
            let Some(file_name) = path.file_name().and_then(|s| s.to_str()).map(ToString::to_string) else {
                continue;
            };
            let meta = entry.metadata()?;
            let size_bytes = meta.len();
            let mut title = file_name.clone();
            let mut created_at = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
            let mut width = 100u32;
            let mut height = 30u32;

            let header_val = File::open(&path)
                .ok()
                .and_then(|file| {
                    let mut reader = BufReader::new(file);
                    let mut first_line = String::new();
                    reader.read_line(&mut first_line).ok()?;
                    serde_json::from_str::<serde_json::Value>(&first_line).ok()
                });
            if let Some(val) = header_val {
                if let Some(t) = val.get("title").and_then(|v| v.as_str()) {
                    title = t.to_string();
                }
                if let Some(ts) = val.get("timestamp").and_then(|v| v.as_i64()) {
                    created_at = ts;
                }
                if let Some(w) = val.get("width").and_then(|v| v.as_u64()) {
                    width = w as u32;
                }
                if let Some(h) = val.get("height").and_then(|v| v.as_u64()) {
                    height = h as u32;
                }
            }
            out.push(SessionRecordingInfo {
                file_name,
                title,
                created_at,
                size_bytes,
                width,
                height,
            });
        }
        out.sort_by_key(|r| std::cmp::Reverse(r.created_at));
        Ok(out)
    }

    fn resolve_safe_cast_path(&self, file_name: &str) -> Result<PathBuf> {
        let trimmed = file_name.trim();
        if trimmed.is_empty()
            || trimmed.contains('/')
            || trimmed.contains('\\')
            || trimmed.contains("..")
            || !trimmed.ends_with(".cast")
        {
            return Err(anyhow!("invalid recording file name: {file_name}"));
        }
        Ok(self.recordings_dir.join(trimmed))
    }

    pub fn read_recording(&self, file_name: &str) -> Result<String> {
        let path = self.resolve_safe_cast_path(file_name)?;
        let meta = fs::metadata(&path)
            .with_context(|| format!("recording not found: {file_name}"))?;
        if meta.len() as usize > MAX_READ_CAST_BYTES {
            return Err(anyhow!("recording exceeds 64 MiB inline replay limit"));
        }
        fs::read_to_string(&path).with_context(|| format!("failed reading recording {file_name}"))
    }

    pub fn delete_recording(&self, file_name: &str) -> Result<()> {
        let path = self.resolve_safe_cast_path(file_name)?;
        if path.exists() {
            fs::remove_file(&path)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asciicast_v2_record_redact_list_read_and_delete() {
        let dir = std::env::temp_dir().join(format!("arcshell_rec_{}", Uuid::new_v4()));
        let mgr = SessionRecorderManager::new(&dir);
        let fname = mgr.start_recording("pane-1", "prod-web-01", 120, 36).unwrap();
        assert!(mgr.is_recording("pane-1"));
        mgr.record_output("pane-1", b"hello world\r\n");
        mgr.record_output(
            "pane-1",
            b"export AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY\r\n",
        );
        assert_eq!(mgr.stop_recording("pane-1"), Some(fname.clone()));
        assert!(!mgr.is_recording("pane-1"));

        let list = mgr.list_recordings().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].file_name, fname);
        assert_eq!(list[0].title, "prod-web-01");
        assert_eq!(list[0].width, 120);

        let raw = mgr.read_recording(&fname).unwrap();
        assert!(raw.contains("\"version\":2"));
        assert!(raw.contains("hello world"));
        assert!(!raw.contains("wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"));

        assert!(mgr.read_recording("../evil.cast").is_err());
        mgr.delete_recording(&fname).unwrap();
        assert!(mgr.list_recordings().unwrap().is_empty());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn utf8_multibyte_chunks_are_not_corrupted_across_splits() {
        let mut pending = Vec::new();
        let text = "中文终端输出测试";
        let bytes = text.as_bytes();
        // Split right in the middle of a 3-byte Chinese UTF-8 character
        pending.extend_from_slice(&bytes[..4]);
        let p1 = drain_complete_utf8(&mut pending);
        assert_eq!(p1, "中");
        assert_eq!(pending.len(), 1);
        pending.extend_from_slice(&bytes[4..]);
        let p2 = drain_complete_utf8(&mut pending);
        assert_eq!(format!("{p1}{p2}"), text);
        assert!(pending.is_empty());
    }
}
