use serde::Serialize;
pub mod app;
pub mod audio;
pub mod config;
pub mod download;
pub mod files;
pub mod handoff_cmd;
pub mod keepawake_cmd;
pub mod illustrated_note;
pub mod media_auth;
pub mod media_auth_qr;
mod media_auth_storage;
pub mod media_download;
pub mod media_collection;
mod media_dns;
pub(crate) mod media_failure;
pub mod media_input;
pub mod media_proxy;
mod media_probe_tunnel;
pub mod media_subtitles;
pub mod permissions;
pub mod server_cmd;
pub mod skill;
pub mod transcribe;
pub mod ui;
pub mod ytdlp;

pub use transcribe::TranscribeOptions;

/// Structured error response for Tauri commands
#[derive(Debug, Serialize, Clone)]
pub struct CommandError {
    pub code: String,
    pub message: String,
}

impl std::fmt::Display for CommandError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "[{}] {}", self.code, self.message)
    }
}

impl From<eyre::Error> for CommandError {
    fn from(err: eyre::Error) -> Self {
        CommandError {
            code: "internal_error".to_string(),
            message: err.to_string(),
        }
    }
}
