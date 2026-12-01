//! Tauri commands for On-Device AI: Natural Language Query & Predictive Storage Depletion.

use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use jard_clean::Store;
use jard_scan::{
    ai_query::{parse_natural_query as parse_query, ParsedAiQuery},
    predict::{predict_depletion, DepletionForecast, StorageSnapshot},
    Kind,
};
use serde::Serialize;
use tauri::{AppHandle, State};

use crate::{dto, read, NodeDto, Scans};

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AiSearchHit {
    pub node: NodeDto,
    pub path: String,
    pub kind: Kind,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AiSearchResponse {
    pub parsed: ParsedAiQuery,
    pub hits: Vec<AiSearchHit>,
    pub total_matched_bytes: u64,
}

#[tauri::command]
pub(crate) fn parse_natural_query(prompt: String) -> ParsedAiQuery {
    parse_query(&prompt, now())
}

#[tauri::command]
pub(crate) fn search_natural_query(
    scans: State<'_, Scans>,
    store: State<'_, Arc<Store>>,
    scan_id: u32,
    prompt: String,
) -> Result<AiSearchResponse, String> {
    let parsed = parse_query(&prompt, now());
    let shared = scans.tree(scan_id)?;
    let tree = read(&shared);

    let hits: Vec<AiSearchHit> = tree
        .search_in_folder(&parsed.query, parsed.target_folder.as_deref(), parsed.limit)
        .into_iter()
        .filter_map(|node| {
            let path = tree.display_path(node.id)?;
            Some(AiSearchHit {
                node: dto(&tree, &store, node),
                path,
                kind: Kind::of(&node.name),
            })
        })
        .collect();
    let total_bytes: u64 = hits.iter().map(|h| h.node.on_disk).sum();

    Ok(AiSearchResponse {
        parsed,
        hits,
        total_matched_bytes: total_bytes,
    })
}

fn history_file(app: &AppHandle, drive_root: &str) -> Result<PathBuf, String> {
    let dir = crate::paths::data_dir(app)?;
    let key: String = drive_root
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '_' })
        .collect();
    let key = key.trim_matches('_');
    let suffix = if key.is_empty() { "default" } else { key };
    Ok(dir.join(format!("storage_history_{suffix}.json")))
}

#[tauri::command]
pub(crate) fn predict_storage_depletion(
    app: AppHandle,
    drive_root: Option<String>,
) -> Result<DepletionForecast, String> {
    let drives = jard_scan::drives::list();
    let target = match drive_root {
        Some(ref root) => drives.iter().find(|d| d.root.eq_ignore_ascii_case(root)),
        None => drives
            .iter()
            .find(|d| d.root.eq_ignore_ascii_case("C:\\") && d.ready)
            .or_else(|| drives.iter().find(|d| d.ready)),
    };

    let Some(drive) = target else {
        return Err("No active drive found to forecast".into());
    };

    let path = history_file(&app, &drive.root)?;
    let mut snapshots: Vec<StorageSnapshot> = if path.exists() {
        fs::read_to_string(&path)
            .ok()
            .and_then(|data| serde_json::from_str(&data).ok())
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    let current_time = now();

    // Append current snapshot if more than 30 minutes since last recording
    let should_record = snapshots.last().is_none_or(|last| {
        current_time.saturating_sub(last.timestamp) >= 1800
    });

    if should_record {
        snapshots.push(StorageSnapshot {
            timestamp: current_time,
            free_bytes: drive.free,
            total_bytes: drive.total,
        });
        // Keep up to 120 historical records
        if snapshots.len() > 120 {
            snapshots.remove(0);
        }
        if let Ok(json) = serde_json::to_string_pretty(&snapshots) {
            let _ = fs::write(&path, json);
        }
    }

    Ok(predict_depletion(&snapshots, drive.free, drive.total, current_time))
}
