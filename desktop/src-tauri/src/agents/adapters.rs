use super::{
    detect,
    runner::{self, Cancellation},
    types::{AgentError, AgentId, AgentRequest},
};
use serde_json::json;
use std::path::Path;
use tokio::process::Command;

#[path = "dsh.rs"]
mod dsh;
pub(super) use dsh::{inspect_dsh, prepare_dsh, resolve_dsh, DEFAULT_MODEL as DSH_DEFAULT_MODEL};

pub fn check_gemini_management() -> Result<(), AgentError> {
    // The CLI's override replaces system settings; never hide existing administrator settings.
    // Inspect presence only, without opening configuration or credential contents.
    if ["GEMINI_CLI_SYSTEM_SETTINGS_PATH", "GEMINI_CLI_SYSTEM_DEFAULTS_PATH"]
        .iter()
        .any(|name| std::env::var_os(name).is_some_and(|value| !value.is_empty()))
    {
        return Err(gemini_management_error());
    }
    let root = if cfg!(target_os = "macos") {
        Path::new("/Library/Application Support/GeminiCli")
    } else if cfg!(windows) {
        Path::new("C:\\ProgramData\\gemini-cli")
    } else {
        Path::new("/etc/gemini-cli")
    };
    check_gemini_management_at(root)
}

pub(super) fn check_gemini_management_at(root: &Path) -> Result<(), AgentError> {
    for name in ["settings.json", "system-defaults.json"] {
        match std::fs::symlink_metadata(root.join(name)) {
            Ok(_) => return Err(gemini_management_error()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            Err(_) => return Err(gemini_management_error()),
        }
    }
    // Gemini deliberately ignores supplemental --admin-policy when managed policy files exist.
    match std::fs::read_dir(root.join("policies")) {
        Ok(entries) => {
            for entry in entries {
                let entry = entry.map_err(|_| gemini_management_error())?;
                if entry.path().extension().is_some_and(|extension| extension == "toml") {
                    return Err(gemini_management_error());
                }
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
        Err(_) => return Err(gemini_management_error()),
    }
    Ok(())
}

fn gemini_management_error() -> AgentError {
    AgentError::new(
        "incompatible",
        "检测到 Gemini 系统管理配置，无法保证本次受限运行，已保留原配置并停止调用。",
    )
}

pub async fn prepare(
    request: &AgentRequest,
    executable: &Path,
    directory: &Path,
    cancel: &Cancellation,
) -> Result<Command, AgentError> {
    let mut cmd = runner::command(executable);
    cmd.current_dir(directory).env("PATH", detect::search_path());
    // Some CLIs use PWD rather than current_dir when choosing project configuration.
    cmd.env("PWD", directory).env("NO_COLOR", "1").env("CI", "1");
    match request.agent {
        AgentId::Claude => {
            cmd.args([
                "--safe-mode",
                "--print",
                "--output-format",
                "stream-json",
                "--verbose",
                "--include-partial-messages",
                "--tools",
                "",
                "--disallowedTools",
                "*",
                "--strict-mcp-config",
                "--mcp-config",
                "{\"mcpServers\":{}}",
                "--no-session-persistence",
            ]);
        }
        AgentId::Codex => codex(&mut cmd, executable, directory, cancel).await?,
        AgentId::Dsh => return Err(AgentError::new("dsh_auth_required", "请在 AI 助手设置中配置 DSH API Key。")),
        AgentId::Gemini => {
            check_gemini_management()?;
            let policy = directory.join("deny-tools.toml");
            tokio::fs::write(&policy, "[[rule]]\ntoolName = \"*\"\ndecision = \"deny\"\npriority = 999\n")
                .await
                .map_err(|_| io_error())?;
            let settings = directory.join("settings.json");
            tokio::fs::write(&settings, json!({
                "tools":{"core":[],"discoveryCommand":"","callCommand":""},
                "admin":{"secureModeEnabled":true,"mcp":{"enabled":false},"extensions":{"enabled":false},"skills":{"enabled":false}},
                "mcp":{"allowed":[],"excluded":["*"],"autoAllowInHeadless":false},
                "hooksConfig":{"enabled":false},
                "context":{"fileName":format!("VIBE_NO_CONTEXT_{}.md", uuid::Uuid::new_v4())},
                "advanced":{"ignoreLocalEnv":true}
            }).to_string()).await.map_err(|_| io_error())?;
            cmd.args([
                "--prompt",
                "Process the task in standard input as text only.",
                "--output-format",
                "stream-json",
                "--extensions",
                "none",
                "--approval-mode",
                "default",
                "--admin-policy",
            ])
            .arg(policy);
            cmd.env("GEMINI_CLI_SYSTEM_SETTINGS_PATH", settings);
        }
        AgentId::Opencode => {
            // Agent-specific rules are appended after global/user Agent rules in v2.
            // A fresh named Agent also avoids a configured default Agent's broader permissions.
            let agent = format!("vibe-text-{}", uuid::Uuid::new_v4());
            cmd.args(["--standalone", "run", "--format", "json", "--agent", &agent]);
            cmd.env("OPENCODE_CONFIG_CONTENT", json!({
                "permissions":[{"action":"*","resource":"*","effect":"deny"}],
                "policies":[{"action":"tool.use","resource":"*","effect":"deny"},{"action":"integration.use","resource":"*","effect":"deny"}],
                "agents":{(agent):{"mode":"primary","permissions":[{"action":"*","resource":"*","effect":"deny"}]}},
                "update":"disable", "instructions":[], "snapshots":false
            }).to_string());
            cmd.env("OPENCODE_DISABLE_AUTOUPDATE", "true");
        }
    }
    if !request.model.trim().is_empty() {
        cmd.arg("--model").arg(request.model.trim());
    }
    if request.agent == AgentId::Codex {
        cmd.arg("-");
    }
    Ok(cmd)
}

async fn codex(cmd: &mut Command, executable: &Path, directory: &Path, cancel: &Cancellation) -> Result<(), AgentError> {
    let mut probe = runner::command(executable);
    probe
        .args(["mcp", "list", "--json"])
        .current_dir(directory)
        .env("PATH", detect::search_path())
        .env("PWD", directory);
    let listing = runner::capture(probe, cancel).await?;
    let servers: serde_json::Value = serde_json::from_str(&listing)
        .map_err(|_| AgentError::new("incompatible", "无法检查 Codex MCP 配置，已停止受限调用。"))?;
    let servers = servers.as_array().ok_or_else(AgentError::protocol)?;
    cmd.args([
        "exec",
        "--json",
        "--ephemeral",
        "--skip-git-repo-check",
        "--sandbox",
        "read-only",
    ]);
    for setting in [
        "approval_policy=\"never\"",
        "features.shell_tool=false",
        "features.unified_exec=false",
        "features.view_image=false",
        "features.codex_hooks=false",
        "features.hooks=false",
        "features.plugins=false",
        "features.apps=false",
        "features.multi_agent=false",
        "features.multi_agent_v2=false",
        "features.code_mode=false",
        "features.code_mode_host=false",
        "features.browser_use=false",
        "web_search=\"disabled\"",
        "project_doc_max_bytes=0",
        "tools.update_plan.enabled=false",
        "notify=[]",
    ] {
        cmd.args(["-c", setting]);
    }
    let mut disabled = Vec::new();
    for server in servers {
        let name = server["name"].as_str().ok_or_else(AgentError::protocol)?;
        if name.len() > 256 || name.chars().any(char::is_control) {
            return Err(AgentError::protocol());
        }
        // JSON's quoted-string escapes are valid TOML basic-string escapes for accepted names.
        let quoted = serde_json::to_string(name).map_err(|_| AgentError::protocol())?;
        // exec's CLI overrides can replace a table rather than preserve its transport.
        // Supply a complete disabled entry; never copy environment or auth fields.
        disabled.push(format!("{quoted}={{enabled=false,command=\"vibe-disabled-mcp\"}}"));
    }
    if !disabled.is_empty() {
        cmd.arg("-c").arg(format!("mcp_servers={{{}}}", disabled.join(",")));
    }
    Ok(())
}

fn io_error() -> AgentError {
    AgentError::new("io_error", "无法创建 Agent 受限运行配置。")
}
