use super::{
    protocol::{classify_failure, Protocol},
    runner::{self, AgentState, Cancellation},
    types::{AgentId, AgentRequest},
};
use std::time::Duration;

#[test]
fn claude_partial_messages_are_not_repeated_by_final_events() {
    let mut parser = Protocol::new(AgentId::Claude);
    let lines = [
        r#"{"type":"system","subtype":"init"}"#,
        r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hello"}}}"#,
        r#"{"type":"assistant","message":{"id":"a","content":[{"type":"text","text":"Hello"}]}}"#,
        r#"{"type":"result","subtype":"success","is_error":false,"result":"Hello"}"#,
    ];
    let pieces: Vec<_> = lines.iter().filter_map(|line| parser.line(line).unwrap()).collect();
    assert_eq!(pieces, ["Hello"]);
    assert_eq!(parser.finish().unwrap(), "Hello");
}

#[test]
fn codex_only_accepts_completed_assistant_items() {
    let mut parser = Protocol::new(AgentId::Codex);
    for line in [
        r#"{"type":"item.completed","item":{"id":"r","type":"reasoning","text":"private thought"}}"#,
        r#"{"type":"item.completed","item":{"id":"t","type":"command_execution","aggregated_output":"tool output"}}"#,
        r#"{"type":"item.completed","item":{"id":"a","type":"agent_message","text":"Answer"}}"#,
        r#"{"type":"item.completed","item":{"id":"a","type":"agent_message","text":"Answer"}}"#,
        r#"{"type":"turn.completed","usage":{}}"#,
    ] {
        parser.line(line).unwrap();
    }
    assert_eq!(parser.finish().unwrap(), "Answer");
}

#[test]
fn dsh_returns_only_the_final_answer_of_a_completed_turn() {
    let mut parser = Protocol::new(AgentId::Dsh);
    for line in [
        r#"{"type":"session","sessionId":"separate"}"#,
        r#"{"type":"thinking","text":"private reasoning"}"#,
        r#"{"type":"text","text":"truncated answer","truncated":true}"#,
        r#"{"type":"status","phase":"turn_end","reason":{"kind":"completed"}}"#,
    ] {
        assert_eq!(parser.line(line).unwrap(), None);
    }
    assert_eq!(
        parser.line(r#"{"type":"final","text":"Full answer"}"#).unwrap().as_deref(),
        Some("Full answer"),
    );
    assert_eq!(parser.finish().unwrap(), "Full answer");

    let mut parser = Protocol::new(AgentId::Dsh);
    parser
        .line(r#"{"type":"status","phase":"turn_end","reason":{"kind":"error"}}"#)
        .unwrap();
    assert_eq!(parser.line(r#"{"type":"final","text":"Partial answer"}"#).unwrap(), None);
    assert!(parser.finish().is_err());
}

#[test]
fn dsh_rejects_tools_and_external_executables() {
    let error = super::detect::resolve(AgentId::Dsh, "/usr/local/bin/dsh").unwrap_err();
    assert_eq!(error.code, "invalid_path");
    let mut parser = Protocol::new(AgentId::Dsh);
    let error = parser.line(r#"{"type":"tool_call","tool":"shell"}"#).unwrap_err();
    assert_eq!(error.code, "permission_denied");
    assert!(parser.finish().is_err());
}

#[test]
fn late_protocol_failure_does_not_save_partial_answer() {
    let mut parser = Protocol::new(AgentId::Codex);
    parser
        .line(r#"{"type":"item.completed","item":{"type":"agent_message","text":"partial"}}"#)
        .unwrap();
    let error = parser
        .line(r#"{"type":"turn.failed","error":{"message":"invalid api key sk-secret-example"}}"#)
        .unwrap_err();
    assert_eq!(error.code, "auth_required");
    assert!(!error.message.contains("sk-secret"));
    assert!(parser.finish().is_err());
}

#[test]
fn gemini_filters_user_and_tool_messages() {
    let mut parser = Protocol::new(AgentId::Gemini);
    for line in [
        r#"{"type":"message","role":"user","content":"input"}"#,
        r#"{"type":"tool_result","output":"tool output"}"#,
        r#"{"type":"message","role":"assistant","content":"Good "}"#,
        r#"{"type":"message","role":"assistant","content":"answer"}"#,
        r#"{"type":"result","status":"success"}"#,
    ] {
        parser.line(line).unwrap();
    }
    assert_eq!(parser.finish().unwrap(), "Good answer");
}

#[test]
fn opencode_accepts_blocks_and_requires_successful_finish() {
    let mut parser = Protocol::new(AgentId::Opencode);
    parser
        .line(r#"{"type":"text","part":{"id":"a","text":"Complete block"}}"#)
        .unwrap();
    parser
        .line(r#"{"type":"text","part":{"id":"a","text":"Complete block"}}"#)
        .unwrap();
    parser.line(r#"{"type":"step_finish","part":{"reason":"stop"}}"#).unwrap();
    assert_eq!(parser.finish().unwrap(), "Complete block");
    let mut parser = Protocol::new(AgentId::Opencode);
    parser.line(r#"{"type":"text","part":{"text":"unfinished"}}"#).unwrap();
    assert_eq!(parser.finish().unwrap_err().code, "protocol_error");
}

#[test]
fn usage_follows_terminal_counts_and_does_not_change_the_answer() {
    let mut parser = Protocol::new(AgentId::Claude);
    for line in [
        r#"{"type":"system","subtype":"init","model":"claude-fixture"}"#,
        r#"{"type":"assistant","message":{"id":"a","usage":{"input_tokens":11,"output_tokens":2},"content":[{"type":"text","text":"Answer"}]}}"#,
        r#"{"type":"result","subtype":"success","usage":{"input_tokens":20,"output_tokens":5,"cache_read_input_tokens":7}}"#,
    ] {
        parser.line(line).unwrap();
    }
    let (answer, usage) = parser.finish_with_usage("", None).unwrap();
    assert_eq!(answer, "Answer");
    assert_eq!(usage.model.as_deref(), Some("claude-fixture"));
    assert_eq!(usage.counts.unwrap().total_tokens, Some(32));
}

#[test]
fn dsh_usage_deduplicates_steps_and_never_reports_incomplete_totals() {
    for (last_step, expected) in [
        (
            r#"{"type":"status","phase":"step_end","turn":1,"step":2,"usage":{"inputTokens":2,"outputTokens":3,"totalTokens":5}}"#,
            Some(17),
        ),
        (r#"{"type":"status","phase":"step_end","turn":1,"step":2}"#, None),
    ] {
        let mut parser = Protocol::new(AgentId::Dsh);
        let first_step = r#"{"type":"status","phase":"step_end","turn":1,"step":1,"usage":{"inputTokens":9,"outputTokens":3,"totalTokens":12}}"#;
        for line in [
            first_step,
            first_step,
            last_step,
            r#"{"type":"status","phase":"turn_end","reason":{"kind":"completed"}}"#,
            r#"{"type":"final","text":"Answer"}"#,
        ] {
            parser.line(line).unwrap();
        }
        let (_, usage) = parser.finish_with_usage("", Some("deepseek-fixture")).unwrap();
        assert_eq!(usage.model.as_deref(), Some("deepseek-fixture"));
        assert_eq!(usage.counts.and_then(|counts| counts.total_tokens), expected);
    }
}

#[test]
fn request_validation_keeps_cli_arguments_and_resource_limits_bounded() {
    let request = |model: &str| AgentRequest {
        article_id: None,
        request_id: "test-1".into(),
        agent: AgentId::Claude,
        executable: String::new(),
        model: model.into(),
        prompt: "text".into(),
        timeout_ms: 1000,
    };
    assert!(request("provider/model").validate().is_ok());
    assert!(request("--dangerous").validate().is_err());
    assert!(request("  --dangerous").validate().is_err());
    assert!(request("model\nname").validate().is_err());
    let mut oversized = request("");
    oversized.prompt = "a".repeat(1_048_577);
    assert!(oversized.validate().is_err());
    assert!(serde_json::from_str::<AgentRequest>(r#"{"requestId":"test","agent":"shell","prompt":"x"}"#).is_err());
}

#[test]
fn gemini_refuses_to_replace_managed_settings_or_ignored_policies() {
    let root = tempfile::tempdir().unwrap();
    assert!(super::adapters::check_gemini_management_at(root.path()).is_ok());
    std::fs::write(root.path().join("settings.json"), "do not read this managed file").unwrap();
    assert_eq!(
        super::adapters::check_gemini_management_at(root.path()).unwrap_err().code,
        "incompatible"
    );
    std::fs::remove_file(root.path().join("settings.json")).unwrap();
    std::fs::create_dir(root.path().join("policies")).unwrap();
    std::fs::write(root.path().join("policies/admin.toml"), "do not read this policy").unwrap();
    assert_eq!(
        super::adapters::check_gemini_management_at(root.path()).unwrap_err().code,
        "incompatible"
    );
}

#[test]
fn cancel_before_registration_is_not_lost() {
    let state = AgentState::default();
    state.cancel("early").unwrap();
    assert!(matches!(state.begin("early"), Err(error) if error.code == "cancelled"));
    assert!(matches!(state.begin("early"), Err(error) if error.code == "cancelled"));
}

#[test]
fn failure_diagnostics_are_categorized_without_echoing_raw_content() {
    let error = classify_failure("a very sensitive prompt and token");
    assert_eq!(error.code, "execution_failed");
    assert!(!error.message.contains("sensitive"));
}

#[cfg(unix)]
fn script(source: &str) -> (tempfile::TempDir, std::path::PathBuf) {
    use std::os::unix::fs::PermissionsExt;
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("fixture-cli");
    std::fs::write(&path, format!("#!/bin/sh\n{source}\n")).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
    (directory, path)
}

#[cfg(unix)]
#[tokio::test]
async fn runner_delivers_input_literally_and_drains_stderr_without_deadlock() {
    let (directory, executable) = script("cat\ni=0\nwhile [ $i -lt 4000 ]; do printf 'diagnostic only\\n' >&2; i=$((i+1)); done");
    let input = "$(touch never-created) `id` ; \"引号\"\n";
    let mut cmd = runner::command(&executable);
    cmd.current_dir(directory.path());
    let mut answer = String::new();
    let (status, diagnostics) = runner::run(
        cmd,
        input.into(),
        Duration::from_secs(5),
        &Cancellation::default(),
        |_| {},
        |line| {
            answer.push_str(line);
            Ok(())
        },
    )
    .await
    .unwrap();
    assert!(status.success());
    assert_eq!(answer, input.trim_end());
    assert!(!diagnostics.is_empty());
    assert!(diagnostics.len() <= 16_384);
    assert!(!directory.path().join("never-created").exists());
}

#[cfg(unix)]
#[tokio::test]
async fn runner_times_out_even_when_no_output_is_produced() {
    let (_directory, executable) = script("sleep 30");
    let start = std::time::Instant::now();
    let error = runner::run(
        runner::command(&executable),
        String::new(),
        Duration::from_millis(100),
        &Cancellation::default(),
        |_| {},
        |_| Ok(()),
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "timeout");
    assert!(start.elapsed() < Duration::from_secs(2));
}

#[cfg(unix)]
#[tokio::test]
async fn runner_cancels_and_kills_descendant_group() {
    let (directory, executable) = script("sleep 30 &\necho $! > child.pid\nwait");
    let mut cmd = runner::command(&executable);
    cmd.current_dir(directory.path());
    let cancel = Cancellation::default();
    let cancellation = cancel.clone();
    let pid_file = directory.path().join("child.pid");
    let wait_pid = pid_file.clone();
    let cancel_task = tokio::spawn(async move {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        while !wait_pid.exists() && tokio::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        cancellation.cancel();
    });
    let error = runner::run(cmd, String::new(), Duration::from_secs(10), &cancel, |_| {}, |_| Ok(()))
        .await
        .unwrap_err();
    cancel_task.await.unwrap();
    assert_eq!(error.code, "cancelled");
    let pid = std::fs::read_to_string(pid_file).unwrap();
    // Zombies can remain briefly until the OS reaps them; a killed child cannot keep pipes alive.
    let result = std::process::Command::new("/bin/ps")
        .args(["-o", "stat=", "-p", pid.trim()])
        .output()
        .unwrap();
    let state = String::from_utf8_lossy(&result.stdout);
    assert!(
        state.trim().is_empty() || state.trim().starts_with('Z'),
        "child was still running: {state}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn runner_rejects_excessive_lines_without_buffering_them_all() {
    let (_directory, executable) = script("/usr/bin/awk 'BEGIN {for(i=0;i<1100000;i++)printf \"a\"}'");
    let error = runner::run(
        runner::command(&executable),
        String::new(),
        Duration::from_secs(5),
        &Cancellation::default(),
        |_| {},
        |_| Ok(()),
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "output_limit");
}

#[cfg(unix)]
#[tokio::test]
async fn nonzero_exit_stays_a_failure_even_after_text() {
    let (_directory, executable) = script("printf 'answer\\n'\nexit 9");
    let (status, _) = runner::run(
        runner::command(&executable),
        String::new(),
        Duration::from_secs(5),
        &Cancellation::default(),
        |_| {},
        |_| Ok(()),
    )
    .await
    .unwrap();
    assert!(!status.success());
}

#[tokio::test]
#[ignore = "opt-in local CLI detection; does not call a model"]
async fn local_detection() {
    for status in super::detect::detect(Default::default()).await {
        eprintln!(
            "{:?}: available={} compatible={} version={} error={}",
            status.id,
            status.available,
            status.compatible,
            status.version.as_deref().unwrap_or("-"),
            status.error.as_deref().unwrap_or("-")
        );
    }
}

#[tokio::test]
#[ignore = "opt-in, sends a fixed non-sensitive prompt to VIBE_AGENT_SMOKE CLI"]
async fn local_smoke() {
    let id = std::env::var("VIBE_AGENT_SMOKE").expect("set VIBE_AGENT_SMOKE to claude, codex, gemini or opencode");
    let agent: AgentId = serde_json::from_value(serde_json::Value::String(id)).expect("unsupported Agent ID");
    let request = AgentRequest {
        article_id: None,
        request_id: "local-smoke".into(),
        agent,
        executable: String::new(),
        model: String::new(),
        prompt: "Reply with the single word OK.".into(),
        timeout_ms: 90_000,
    };
    let result = super::execute(&request, &Cancellation::default(), &AgentState::default(), None, |_| Ok(())).await;
    match result {
        Ok((text, _)) => {
            let ok = text.trim() == "OK";
            eprintln!("{agent:?}: ok={ok}");
            assert!(ok, "CLI did not return the expected fixed response");
        }
        Err(error) => {
            eprintln!("{agent:?}: code={} message={}", error.code, error.message);
            panic!("CLI smoke failed");
        }
    }
}

#[tokio::test]
#[ignore = "opt-in, sends synthetic transcript and bundled rules to VIBE_AGENT_SMOKE CLI"]
async fn local_reading_smoke() {
    let id = std::env::var("VIBE_AGENT_SMOKE").expect("set VIBE_AGENT_SMOKE to claude, codex, gemini or opencode");
    let agent: AgentId = serde_json::from_value(serde_json::Value::String(id)).expect("unsupported Agent ID");
    let rules = include_str!("../../../src/lib/ai/skills/transcript-proofread/SKILL.md");
    let data = serde_json::json!({
        "part": 1, "total": 1, "before": "", "after": "",
        "target": "大家好，啊，我们今天聊转录校对。不要把每二十秒当成一个自然段。原始文稿有三个例子，预算是 120 元，不是 210 元。下周四再核对一次，先不发布。这就是今天的安排。"
    });
    let request = AgentRequest {
        article_id: None,
        request_id: "local-reading-smoke".into(), agent, executable: String::new(), model: String::new(),
        prompt: format!("{}\n\n执行内置规则 transcript-proofread，规则版本 1.0.0。这是第 1 / 1 块。必须按返回协议提交本块完整结果。\n转录数据（JSON）：\n{data}", rules.trim()),
        timeout_ms: 120_000,
    };
    let result = super::execute(&request, &Cancellation::default(), &AgentState::default(), None, |_| Ok(())).await;
    let (raw, _) = result.unwrap_or_else(|error| panic!("CLI proofreading failed: {}", error.code));
    let value: serde_json::Value = serde_json::from_str(raw.trim()).expect("CLI must return complete JSON");
    assert_eq!(value["continuesPrevious"], false);
    let text = value["text"].as_str().expect("CLI must return text");
    for required in [
        "大家好",
        "二十秒",
        "三个例子",
        "120",
        "不是",
        "210",
        "周四",
        "不发布",
        "今天的安排",
    ] {
        assert!(
            text.contains(required),
            "CLI did not preserve required synthetic transcript detail"
        );
    }
    assert!(!text.contains("00:00"));
    assert!(!text.contains("##"));
    eprintln!("{agent:?}: bundled proofreading JSON and synthetic content checks passed");
}
