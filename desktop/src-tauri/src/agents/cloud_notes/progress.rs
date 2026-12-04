use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

#[derive(Clone, Deserialize, Serialize)]
#[serde(
    tag = "phase",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Progress {
    Compare {},
    Write {},
    Images { completed_images: usize, total_images: usize },
    Verify {},
}

impl Progress {
    fn parse(line: &str, image_count: usize) -> Option<Self> {
        if line.len() > 128 {
            return None;
        }
        let event: Self = serde_json::from_str(line).ok()?;
        if let Self::Images {
            completed_images,
            total_images,
        } = event
        {
            if total_images == 0 || total_images != image_count || total_images > 240 || completed_images > total_images {
                return None;
            }
        }
        Some(event)
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Notice<'a> {
    progress_id: &'a str,
    #[serde(flatten)]
    progress: Progress,
}

pub(super) fn forward(app: &AppHandle, progress_id: &str, image_count: usize, line: &str) {
    if let Some(progress) = Progress::parse(line, image_count) {
        let _ = app.emit_to("main", "cloud-notes:progress", Notice { progress_id, progress });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forwards_only_scoped_progress_with_bounded_counts() {
        let line = r#"{"phase":"images","completedImages":2,"totalImages":8}"#;
        let msg = Notice {
            progress_id: "request",
            progress: Progress::parse(line, 8).unwrap(),
        };
        assert_eq!(
            serde_json::to_value(msg).unwrap(),
            serde_json::json!({
                "progressId":"request", "phase":"images", "completedImages":2, "totalImages":8
            })
        );
        assert!(Progress::parse(line, 1).is_none());
        for invalid in [
            r#"{"phase":"compare","title":"private"}"#,
            r#"{"phase":"images","completedImages":9,"totalImages":8}"#,
            r#"{"phase":"images","completedImages":-1,"totalImages":8}"#,
            r#"{"phase":"images","completedImages":2,"totalImages":8,"token":"private"}"#,
            r#"{"phase":"images"}"#,
            r#"{"phase":"unknown"}"#,
            r#"{"progressId":"other request","phase":"write"}"#,
        ] {
            assert!(Progress::parse(invalid, 8).is_none());
        }
        for phase in ["compare", "write", "verify"] {
            assert!(Progress::parse(&format!(r#"{{"phase":"{phase}"}}"#), 0).is_some());
        }
    }
}
