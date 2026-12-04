use super::{runner, AgentError, Cancellation};
use serde_json::json;
use std::path::{Path, PathBuf};
use tokio::process::Command;

const VERSION: &str = "0.2.1-rc.2";
pub(crate) const DEFAULT_MODEL: &str = "deepseek-flash";

pub(crate) fn resolve_dsh(explicit: &str) -> Result<PathBuf, AgentError> {
    if !matches!(explicit.trim(), "" | "bundled:dsh") {
        return Err(AgentError::new("invalid_path", "DSH 使用 Sonatario 内置的 CLI。"));
    }
    if !cfg!(target_os = "macos") {
        return Err(not_installed());
    }
    let app = std::env::current_exe().map_err(|_| not_installed())?;
    if let Some(contents) = app.parent().and_then(Path::parent) {
        let bundled = contents.join("Resources/dsh/dsh");
        if bundled.is_file() {
            return Ok(bundled);
        }
    }
    #[cfg(debug_assertions)]
    {
        let staged = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries/dsh-runtime/dsh");
        if staged.is_file() {
            return Ok(staged);
        }
    }
    Err(not_installed())
}

fn not_installed() -> AgentError {
    AgentError::new("not_installed", "缺少内置 DSH CLI，请重新安装 Sonatario。")
}

fn isolated_command(executable: &Path, directory: &Path) -> Command {
    let mut command = runner::command(executable);
    command
        .env_clear()
        .env("HOME", directory)
        .env("TMPDIR", directory)
        .env("DSH_HOME", directory.join("dsh-home"))
        .env("PWD", directory)
        .env("PATH", "/usr/bin:/bin")
        .env("DSH_TELEMETRY_DISABLED", "1")
        .env("DSH_PERMISSION_MODE", "read-only")
        .env("NO_COLOR", "1")
        .env("CI", "1")
        .current_dir(directory);
    command
}

pub(crate) async fn inspect_dsh(path: PathBuf, directory: &Path, cancel: &Cancellation) -> Result<(PathBuf, String), AgentError> {
    let mut probe = isolated_command(&path, directory);
    probe.arg("--version");
    if runner::capture(probe, cancel).await?.trim() != VERSION {
        return Err(AgentError::new(
            "incompatible",
            "内置 DSH CLI 版本不匹配，请重新安装 Sonatario。",
        ));
    }
    let mut probe = isolated_command(&path, directory);
    let patch = write_text_profile(directory, "")?;
    probe.args(["--profile", "headless", "--patch"]).arg(patch).arg("--help");
    let help = runner::capture(probe, cancel).await?;
    if !help.contains("--json") || !help.contains("stdin") {
        return Err(AgentError::new("incompatible", "内置 DSH CLI 不支持无界面 JSON 输出。"));
    }
    Ok((path, VERSION.into()))
}

pub(crate) fn prepare_dsh(executable: &Path, directory: &Path, model: &str, key: &str) -> Result<Command, AgentError> {
    let patch = write_text_profile(directory, model)?;
    let mut command = isolated_command(executable, directory);
    command
        .args(["--profile", "headless", "--patch"])
        .arg(patch)
        .args(["--json", "-"])
        .env("DEEPSEEK_API_KEY", key);
    Ok(command)
}

fn write_text_profile(directory: &Path, model: &str) -> Result<PathBuf, AgentError> {
    // These are the tool and extension rows of the pinned base/headless profiles.
    let disabled = [
        "plugin-manager",
        "tool-plugin-manager",
        "hmr",
        "plugin-package-inventory-deepseek",
        "agent-instructions",
        "skill",
        "skill-filesystem",
        "tool-skill",
        "tool-working-directory",
        "tool-bash",
        "tool-pwsh",
        "tool-jobs",
        "tool-fs",
        "tool-fs-search",
        "plan-mode",
        "subagent",
        "subagent-spawn-in-process",
        "subagent-fork-in-process",
        "tool-subagent",
        "tool-subagent-fork",
        "tool-subagent-control",
        "tool-subagent-list-agents",
        "ptc-runtime",
        "workflow-ptc",
        "tool-workflow",
        "tool-todo",
        "tool-goal",
        "goal-round-driver",
        "tool-web",
        "mcp-resources",
        "web-search-deepseek",
        "web-deepseek-api",
        "web-fetch-http",
        "session-title-llm",
        "session-telemetry-otel",
        "llm-pi-ai",
        "llm-deepseek-account",
    ];
    let mut rows = disabled
        .iter()
        .map(|id| json!({ "id": id, "disabled": true }))
        .collect::<Vec<_>>();
    rows.extend([
        json!({ "id": "tools", "config": { "mode": "native" } }),
        json!({ "id": "system-prompt", "config": { "personaPrefix": "You are Sonatario's text assistant. Follow the task using only the text supplied in the prompt." } }),
        json!({ "id": "agent-default-model", "config": {
            "provider": "deepseek-official",
            "model": if model.trim().is_empty() { DEFAULT_MODEL } else { model.trim() },
        } }),
    ]);
    // JSON is valid YAML and keeps model IDs as scalar strings.
    let path = directory.join("sonatario-text-only.yml");
    let contents = serde_json::to_vec(&rows).map_err(|_| AgentError::protocol())?;
    std::fs::write(&path, contents).map_err(|_| AgentError::new("io_error", "无法创建 DSH 运行配置。"))?;
    Ok(path)
}
