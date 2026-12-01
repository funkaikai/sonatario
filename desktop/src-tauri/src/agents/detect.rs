use super::{
    runner::{self, Cancellation},
    types::{AgentConfig, AgentError, AgentId, AgentStatus},
};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

/// Finder-launched apps do not inherit shell startup files. Add common CLI bins explicitly.
pub fn search_path() -> std::ffi::OsString {
    let mut paths = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect::<Vec<_>>())
        .unwrap_or_default();
    paths.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].map(PathBuf::from));
    if let Some(home) = std::env::var_os("HOME") {
        let home = PathBuf::from(home);
        for suffix in [".local/bin", ".npm-global/bin", ".bun/bin", ".opencode/bin", ".cargo/bin"] {
            paths.push(home.join(suffix));
        }
        // NVM installations cannot be found from a fixed PATH on a GUI launch.
        if let Ok(versions) = std::fs::read_dir(home.join(".nvm/versions/node")) {
            let mut versions = versions
                .filter_map(Result::ok)
                .map(|entry| entry.path().join("bin"))
                .collect::<Vec<_>>();
            versions.sort();
            versions.reverse();
            paths.extend(versions);
        }
    }
    paths.dedup();
    std::env::join_paths(paths).unwrap_or_else(|_| std::ffi::OsString::from("/usr/bin:/bin"))
}

pub fn resolve(agent: AgentId, explicit: &str) -> Result<PathBuf, AgentError> {
    if agent == AgentId::Dsh {
        return super::adapters::resolve_dsh(explicit);
    }
    let path = if explicit.trim().is_empty() {
        which::which_in(agent.binary(), Some(search_path()), "/")
            .map_err(|_| AgentError::new("not_installed", "未检测到 CLI，请先安装或选择可执行文件。"))?
    } else {
        let path = Path::new(explicit);
        if explicit.len() > 4096 || !path.is_absolute() || explicit.chars().any(char::is_control) {
            return Err(AgentError::new("invalid_path", "请选择 CLI 的绝对可执行文件路径。"));
        }
        which::which(path).map_err(|_| AgentError::new("invalid_path", "所选路径不是可执行文件。"))?
    };
    std::fs::canonicalize(path).map_err(|_| AgentError::new("invalid_path", "CLI 可执行文件不可用。"))
}

pub async fn inspect(agent: AgentId, explicit: &str, cancel: &Cancellation) -> Result<(PathBuf, String), AgentError> {
    let path = resolve(agent, explicit)?;
    let dir = tempfile::tempdir().map_err(|_| AgentError::new("io_error", "无法创建 CLI 检测目录。"))?;
    if agent == AgentId::Dsh {
        return super::adapters::inspect_dsh(path, dir.path(), cancel).await;
    }
    let mut cmd = runner::command(&path);
    cmd.arg("--version").current_dir(dir.path()).env("PATH", search_path());
    let version = runner::capture(cmd, cancel).await?;
    let version = sanitize_version(agent, &version)?;
    let mut cmd = runner::command(&path);
    if agent == AgentId::Codex {
        cmd.arg("exec");
    }
    cmd.arg("--help").current_dir(dir.path()).env("PATH", search_path());
    let help = runner::capture(cmd, cancel).await?;
    let required: &[&str] = match agent {
        AgentId::Claude => &[
            "--safe-mode",
            "--tools",
            "--disallowedTools",
            "--strict-mcp-config",
            "--mcp-config",
            "--include-partial-messages",
            "--no-session-persistence",
            "--output-format",
        ],
        AgentId::Codex => &["--json", "--ephemeral", "--sandbox", "--skip-git-repo-check", "--config"],
        AgentId::Dsh => unreachable!("DSH is inspected using its bundled profile"),
        AgentId::Gemini => &["--output-format", "--admin-policy", "--extensions", "--prompt"],
        AgentId::Opencode => &["--standalone"],
    };
    if !required.iter().all(|flag| help.contains(flag)) {
        return Err(AgentError::new(
            "incompatible",
            "该 CLI 缺少受限非交互运行所需参数，请更新后重新检查。",
        ));
    }
    if agent == AgentId::Opencode {
        if !version
            .split_whitespace()
            .any(|part| part.trim_start_matches('v').starts_with("2."))
        {
            return Err(AgentError::new("incompatible", "当前仅支持 OpenCode 2.x 的受限运行协议。"));
        }
        let mut cmd = runner::command(&path);
        cmd.args(["run", "--help"]).current_dir(dir.path()).env("PATH", search_path());
        let help = runner::capture(cmd, cancel).await?;
        if !help.contains("--format") {
            return Err(AgentError::new("incompatible", "OpenCode 不支持 JSON 输出。"));
        }
    }
    if agent == AgentId::Codex && !version.contains("0.165.") {
        return Err(AgentError::new(
            "incompatible",
            "当前已验证 Codex CLI 0.165.x 的受限运行配置；请使用兼容版本。",
        ));
    }
    if agent == AgentId::Gemini {
        super::adapters::check_gemini_management()?;
    }
    Ok((path, version))
}

fn sanitize_version(agent: AgentId, output: &str) -> Result<String, AgentError> {
    let version = output
        .lines()
        .find(|line| {
            let lower = line.to_ascii_lowercase();
            (lower.contains(agent.binary()) || (agent == AgentId::Claude && lower.contains("claude code")))
                && line.chars().any(|c| c.is_ascii_digit())
        })
        .or_else(|| {
            output.lines().find(|line| {
                line.trim_start_matches('v')
                    .chars()
                    .next()
                    .is_some_and(|c| c.is_ascii_digit())
            })
        });
    version
        .map(|line| line.chars().filter(|c| !c.is_control()).take(100).collect())
        .ok_or_else(|| AgentError::new("incompatible", "无法识别所选 CLI 的版本。"))
}

pub async fn detect(configs: HashMap<AgentId, AgentConfig>) -> Vec<AgentStatus> {
    let checks = AgentId::ALL.into_iter().map(|id| {
        let executable = configs.get(&id).map(|config| config.executable.clone()).unwrap_or_default();
        async move {
            let resolved = resolve(id, &executable).ok();
            match inspect(id, &executable, &Cancellation::default()).await {
                Ok((path, version)) => AgentStatus {
                    id,
                    available: true,
                    compatible: true,
                    executable: Some(path.to_string_lossy().into()),
                    version: Some(version),
                    error: None,
                },
                Err(error) => AgentStatus {
                    id,
                    available: resolved.is_some(),
                    compatible: false,
                    executable: resolved.map(|path| path.to_string_lossy().into()),
                    version: None,
                    error: Some(error.message),
                },
            }
        }
    });
    futures::future::join_all(checks).await
}
