use chrono::{DateTime, FixedOffset, SecondsFormat, Utc};
use eyre::{Context, Result};
use std::env;
use std::sync::Arc;
use std::{fs::OpenOptions, path::PathBuf};
use tauri::{AppHandle, Manager, Wry};
use tauri_plugin_store::Store;
use tracing_subscriber::fmt::{format::Writer, time::FormatTime};
use tracing_subscriber::{layer::SubscriberExt, EnvFilter, Layer, Registry};

use crate::config;

#[derive(Clone, Copy)]
struct EastEightTime;

fn east_eight_time(time: DateTime<Utc>) -> DateTime<FixedOffset> {
    time.with_timezone(&FixedOffset::east_opt(8 * 60 * 60).expect("UTC+08:00 is a valid offset"))
}

impl FormatTime for EastEightTime {
    fn format_time(&self, writer: &mut Writer<'_>) -> std::fmt::Result {
        write!(
            writer,
            "{}",
            east_eight_time(Utc::now()).to_rfc3339_opts(SecondsFormat::Micros, false)
        )
    }
}

fn log_filename(time: DateTime<Utc>) -> String {
    format!(
        "{}_{}{}",
        config::LOG_FILENAME_PREFIX,
        east_eight_time(time).format("%Y-%m-%d"),
        config::LOG_FILENAME_SUFFIX
    )
}

pub fn get_log_path(app: &AppHandle) -> Result<PathBuf> {
    let config_path = app.path().app_config_dir()?;
    Ok(config_path.join(log_filename(Utc::now())))
}

pub fn setup_logging(app: &AppHandle, _store: Arc<Store<Wry>>) -> Result<()> {
    let sub = Registry::default().with(
        tracing_subscriber::fmt::layer()
            .with_timer(EastEightTime)
            .with_file(true)
            .with_line_number(true)
            .with_ansi(true)
            .with_filter(EnvFilter::from_default_env()),
    );

    // if store
    //     .get("prefs_log_to_file")
    //     .unwrap_or(Value::Bool(false))
    //     .as_bool()
    //     .unwrap_or_default()

    // Enable logs by default. TODO: remove?
    let rust_log = env::var("RUST_LOG").unwrap_or_else(|_| config::DEFAULT_LOG_DIRECTIVE.to_owned());

    let path = get_log_path(app)?;
    let file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path.clone())
        .context(format!("failed to open file at {}", path.display()))?;
    tracing::subscriber::set_global_default(
        sub.with(
            tracing_subscriber::fmt::layer()
                .json()
                .with_timer(EastEightTime)
                .with_writer(file)
                .with_filter(EnvFilter::new(rust_log.clone())),
        ),
    )?;

    tracing::debug!("LEVEL {}", rust_log);
    tracing::debug!("Setup logging to file at {}", path.display());
    // tracing::subscriber::set_global_default(sub)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;
    use std::io::{self, Write};
    use std::sync::Mutex;

    #[derive(Clone, Default)]
    struct LogBuffer(Arc<Mutex<Vec<u8>>>);

    impl Write for LogBuffer {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.0.lock().unwrap().write(bytes)
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn log_filename_uses_east_eight_day_boundary() {
        let before_midnight = Utc.with_ymd_and_hms(2026, 11, 17, 15, 59, 59).unwrap();
        let midnight = Utc.with_ymd_and_hms(2026, 11, 17, 16, 0, 0).unwrap();

        assert_eq!(log_filename(before_midnight), "log_2026-11-17.txt");
        assert_eq!(log_filename(midnight), "log_2026-11-18.txt");
        assert_eq!(east_eight_time(midnight).timestamp(), midnight.timestamp());
    }

    #[test]
    fn json_log_timestamp_includes_east_eight_offset() {
        let output = LogBuffer::default();
        let writer = output.clone();
        let subscriber = Registry::default().with(
            tracing_subscriber::fmt::layer()
                .json()
                .with_timer(EastEightTime)
                .with_writer(move || writer.clone()),
        );
        tracing::subscriber::with_default(subscriber, || tracing::info!("timezone-check"));

        let log: serde_json::Value = serde_json::from_slice(&output.0.lock().unwrap()).unwrap();
        let timestamp = log["timestamp"].as_str().unwrap();
        assert_current_east_eight_time(timestamp);
        assert_eq!(log["fields"]["message"], "timezone-check");
    }

    #[test]
    fn terminal_log_timestamp_includes_east_eight_offset() {
        let output = LogBuffer::default();
        let writer = output.clone();
        let subscriber = Registry::default().with(
            tracing_subscriber::fmt::layer()
                .with_timer(EastEightTime)
                .with_ansi(false)
                .with_writer(move || writer.clone()),
        );
        tracing::subscriber::with_default(subscriber, || tracing::info!("timezone-check"));

        let log = String::from_utf8(output.0.lock().unwrap().clone()).unwrap();
        assert_current_east_eight_time(log.split_whitespace().next().unwrap());
        assert!(log.contains("timezone-check"));
    }

    fn assert_current_east_eight_time(timestamp: &str) {
        assert!(timestamp.ends_with("+08:00"));
        let time = DateTime::parse_from_rfc3339(timestamp).unwrap();
        assert_eq!(time.offset().local_minus_utc(), 8 * 60 * 60);
        assert!((Utc::now().signed_duration_since(time).num_seconds()).abs() < 5);
    }
}
