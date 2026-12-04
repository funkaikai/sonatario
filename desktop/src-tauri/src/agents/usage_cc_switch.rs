//! CC Switch 的用量字段解析摘录；仅解析本应用收到的 CLI/API 响应，不扫描用户会话。
//!
//! 上游固定提交：7c67cd13c1b87a8ceb0bbe0a1dfec2104df412fa
//! https://github.com/farion1231/cc-switch/blob/7c67cd13c1b87a8ceb0bbe0a1dfec2104df412fa/src-tauri/src/proxy/usage/parser.rs#L132
//! https://github.com/farion1231/cc-switch/blob/7c67cd13c1b87a8ceb0bbe0a1dfec2104df412fa/src-tauri/src/services/session_usage_codex.rs#L1011
//!
//! 适配：移除上游数据库、计价和模型归属；保留 u64 与缺失值；Claude 将互斥的
//! fresh/cache 输入合为总输入；Codex 的输入已经包含缓存、输出已经包含推理。
//! 原生 CLI 外壳和推理明细按官方 schema 补充，不将缺失字段估算为 token 数。
//!
//! MIT License
//!
//! Copyright (c) 2025 Jason Young
//!
//! Permission is hereby granted, free of charge, to any person obtaining a copy
//! of this software and associated documentation files (the "Software"), to deal
//! in the Software without restriction, including without limitation the rights
//! to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
//! copies of the Software, and to permit persons to whom the Software is
//! furnished to do so, subject to the following conditions:
//!
//! The above copyright notice and this permission notice shall be included in all
//! copies or substantial portions of the Software.
//!
//! THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
//! IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
//! FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//! AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
//! LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
//! OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
//! SOFTWARE.

use super::usage_types::UsageCounts;
use serde_json::Value;

/// 缺失/null 保留为未知；拒绝负数、小数或字符串，避免把无效字段当作零。
fn count(value: Option<&Value>) -> Option<Option<u64>> {
    match value {
        None | Some(Value::Null) => Some(None),
        Some(value) => value.as_u64().map(Some),
    }
}

/// Claude CLI result / assistant.message，或 Anthropic-compatible message 响应。
/// 调用方负责区分单条消息和终态累计用量，避免二者相加。
pub(super) fn claude(value: &Value) -> Option<UsageCounts> {
    if value.get("type").and_then(Value::as_str) == Some("result") {
        if let Some(models) = value.get("modelUsage") {
            return claude_model_totals(models);
        }
    }
    let body = if value.get("usage").is_some() {
        value
    } else if value.get("type").and_then(Value::as_str) == Some("assistant") {
        value.get("message")?
    } else {
        return None;
    };
    let usage = body.get("usage")?.as_object()?;
    // Adapted from CC Switch TokenUsage::from_claude_response.
    let fresh_input = count(usage.get("input_tokens"))?;
    let output_tokens = count(usage.get("output_tokens"))?;
    let cache_read_tokens = count(usage.get("cache_read_input_tokens"))?;
    let cache_write_tokens = count(usage.get("cache_creation_input_tokens"))?;
    // Official Anthropic SDK @anthropic-ai/sdk 0.129.0 Usage/OutputTokensDetails:
    // output_tokens is inclusive; thinking_tokens is only a decomposition.
    let reasoning_tokens = count(
        usage
            .get("output_tokens_details")
            .and_then(|details| details.get("thinking_tokens")),
    )?;
    // Upstream optional caches default to zero for normalization. Keep the
    // original Option fields so an unreported cache is not displayed as zero.
    let input_tokens = fresh_input.and_then(|input| {
        input
            .checked_add(cache_read_tokens.unwrap_or(0))?
            .checked_add(cache_write_tokens.unwrap_or(0))
    });
    let total_tokens = input_tokens
        .zip(output_tokens)
        .and_then(|(input, output)| input.checked_add(output));
    let counts = UsageCounts {
        input_tokens,
        output_tokens,
        total_tokens,
        cache_read_tokens,
        cache_write_tokens,
        reasoning_tokens,
        ..UsageCounts::default()
    };
    counts.has_any().then_some(counts)
}

/// 官方 @anthropic-ai/claude-agent-sdk 0.3.335 sdk.d.ts ModelUsage / SDKResultSuccess：
/// result.usage 仅包含主循环；modelUsage 含 query pipeline 的辅助调用，应优先使用。
/// 这里只适配官方 camelCase 字段，再复用上面的 CC Switch 字段解析和缓存口径。
fn claude_model_totals(models: &Value) -> Option<UsageCounts> {
    let models = models.as_object()?;
    if models.is_empty() || models.len() > 128 {
        return None;
    }
    let mut total = None;
    for model in models.values() {
        let model = model.as_object()?;
        // These four fields are required in the official native ModelUsage.
        // Reject an incomplete entry instead of silently dropping one model or
        // falling back to the narrower main-loop usage and undercounting.
        for field in [
            "inputTokens",
            "outputTokens",
            "cacheReadInputTokens",
            "cacheCreationInputTokens",
        ] {
            model.get(field)?.as_u64()?;
        }
        let mapped = serde_json::json!({"usage": {
            "input_tokens": model.get("inputTokens"),
            "output_tokens": model.get("outputTokens"),
            "cache_read_input_tokens": model.get("cacheReadInputTokens"),
            "cache_creation_input_tokens": model.get("cacheCreationInputTokens"),
            "output_tokens_details": {"thinking_tokens": model.get("thinkingTokens")}
        }});
        let counts = claude(&mapped)?;
        total = Some(match total {
            None => counts,
            Some(previous) => UsageCounts::complete_sum(previous, counts),
        });
    }
    total.filter(|counts| counts.has_any())
}

/// 多模型累计不能归属给某一个模型；调用方可仅在该函数返回 Some 时展示模型。
pub(super) fn claude_single_model(value: &Value) -> Option<&str> {
    let models = value.get("modelUsage")?.as_object()?;
    (models.len() == 1)
        .then(|| models.keys().next().map(String::as_str))
        .flatten()
        .filter(|model| !model.trim().is_empty())
}

/// Codex exec --json turn.completed 的原生 usage；不是 Responses API 外壳。
/// https://github.com/openai/codex/blob/rust-v0.165.0/codex-rs/exec/src/exec_events.rs#L59
pub(super) fn codex(value: &Value) -> Option<UsageCounts> {
    let usage = value.get("usage")?.as_object()?;
    // Adapted from CC Switch parse_cumulative_tokens: preserve native cache
    // field precedence and total-input semantics without cumulative subtraction.
    // Each Sonatario CLI invocation has its own terminal turn result.
    let input_tokens = count(usage.get("input_tokens"))?;
    let output_tokens = count(usage.get("output_tokens"))?;
    let cache_read_tokens = count(
        usage
            .get("cached_input_tokens")
            .or_else(|| usage.get("cache_read_input_tokens")),
    )?;
    let cache_write_tokens = count(usage.get("cache_write_input_tokens"))?;
    let reasoning_tokens = count(usage.get("reasoning_output_tokens"))?;
    let total_tokens = count(usage.get("total_tokens"))?.or_else(|| {
        input_tokens
            .zip(output_tokens)
            .and_then(|(input, output)| input.checked_add(output))
    });
    let counts = UsageCounts {
        input_tokens,
        output_tokens,
        total_tokens,
        cache_read_tokens,
        cache_write_tokens,
        reasoning_tokens,
        ..UsageCounts::default()
    };
    counts.has_any().then_some(counts)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn claude_upstream_fixture_counts_cache_once() {
        // CC Switch session_usage.rs test_parse_usage_from_jsonl_line fixture.
        let counts = claude(&json!({"type":"assistant","message":{"usage":{
            "input_tokens":3,"output_tokens":150,
            "cache_read_input_tokens":5000,"cache_creation_input_tokens":10000
        }}}))
        .unwrap();
        assert_eq!(counts.input_tokens, Some(15003));
        assert_eq!(counts.output_tokens, Some(150));
        assert_eq!(counts.total_tokens, Some(15153));
        assert_eq!(counts.cache_read_tokens, Some(5000));
        assert_eq!(counts.cache_write_tokens, Some(10000));
    }

    #[test]
    fn claude_terminal_result_and_api_message_share_usage_contract() {
        for kind in ["result", "message"] {
            let counts = claude(&json!({"type":kind,"usage":{
                "input_tokens":7,"output_tokens":20,
                "cache_read_input_tokens":null,"cache_creation_input_tokens":null,
                "output_tokens_details":{"thinking_tokens":12}
            }}))
            .unwrap();
            assert_eq!(counts.input_tokens, Some(7));
            assert_eq!(counts.total_tokens, Some(27));
            assert_eq!(counts.reasoning_tokens, Some(12));
            assert_eq!(counts.cache_read_tokens, None);
            assert_eq!(counts.cache_write_tokens, None);
        }
    }

    #[test]
    fn claude_cache_ttl_details_are_not_added_twice() {
        let counts = claude(&json!({"usage":{
            "input_tokens":2,"output_tokens":1,"cache_creation_input_tokens":1000,
            "cache_creation":{"ephemeral_5m_input_tokens":400,"ephemeral_1h_input_tokens":600}
        }}))
        .unwrap();
        assert_eq!(counts.total_tokens, Some(1003));
        assert_eq!(counts.cache_write_tokens, Some(1000));
    }

    #[test]
    fn claude_model_usage_includes_auxiliary_calls_instead_of_main_loop_only() {
        let value = json!({"type":"result", "usage":{"input_tokens":1,"output_tokens":1},
        "modelUsage": {
            "main-model":{"inputTokens":10,"outputTokens":20,
                "cacheReadInputTokens":30,"cacheCreationInputTokens":40,"thinkingTokens":5},
            "helper-model":{"inputTokens":2,"outputTokens":3,
                "cacheReadInputTokens":4,"cacheCreationInputTokens":5,"thinkingTokens":1}
        }});
        let counts = claude(&value).unwrap();
        assert_eq!(counts.input_tokens, Some(91));
        assert_eq!(counts.output_tokens, Some(23));
        assert_eq!(counts.total_tokens, Some(114));
        assert_eq!(counts.cache_read_tokens, Some(34));
        assert_eq!(counts.cache_write_tokens, Some(45));
        assert_eq!(counts.reasoning_tokens, Some(6));
        assert_eq!(claude_single_model(&value), None);
    }

    #[test]
    fn claude_incomplete_model_totals_do_not_fall_back_to_narrower_usage() {
        for models in [json!(null), json!({}), json!({"a":{"inputTokens":1,"outputTokens":2}})] {
            assert!(claude(&json!({"type":"result","usage":{"input_tokens":9,"output_tokens":10},
                "modelUsage":models}))
            .is_none());
        }
        let value = json!({"type":"result","modelUsage":{"a":{
            "inputTokens":1,"outputTokens":2,"cacheReadInputTokens":0,"cacheCreationInputTokens":0
        }}});
        let counts = claude(&value).unwrap();
        assert_eq!(counts.total_tokens, Some(3));
        assert_eq!(counts.reasoning_tokens, None);
        assert_eq!(claude_single_model(&value), Some("a"));
    }

    #[test]
    fn codex_native_turn_does_not_double_count_cache_or_reasoning() {
        let counts = codex(&json!({"type":"turn.completed","usage":{
            "input_tokens":1000,"cached_input_tokens":600,"cache_write_input_tokens":100,
            "output_tokens":300,"reasoning_output_tokens":200
        }}))
        .unwrap();
        assert_eq!(counts.input_tokens, Some(1000));
        assert_eq!(counts.output_tokens, Some(300));
        assert_eq!(counts.total_tokens, Some(1300));
        assert_eq!(counts.cache_read_tokens, Some(600));
        assert_eq!(counts.cache_write_tokens, Some(100));
        assert_eq!(counts.reasoning_tokens, Some(200));
    }

    #[test]
    fn codex_preserves_upstream_cache_alias_precedence() {
        let counts = codex(&json!({"usage":{
            "input_tokens":100,"output_tokens":20,
            "cached_input_tokens":0,"cache_read_input_tokens":50
        }}))
        .unwrap();
        assert_eq!(counts.cache_read_tokens, Some(0));
        let counts = codex(&json!({"usage":{"cache_read_input_tokens":50}})).unwrap();
        assert_eq!(counts.cache_read_tokens, Some(50));
        assert_eq!(counts.input_tokens, None);
        assert_eq!(counts.total_tokens, None);
    }

    #[test]
    fn absent_fields_stay_unknown_and_reported_zero_is_valid() {
        for parse in [claude as fn(&Value) -> Option<UsageCounts>, codex] {
            for value in [json!({}), json!({"usage":null}), json!({"usage":{}})] {
                assert!(parse(&value).is_none());
            }
            let partial = parse(&json!({"usage":{"output_tokens":0}})).unwrap();
            assert_eq!(partial.input_tokens, None);
            assert_eq!(partial.output_tokens, Some(0));
            assert_eq!(partial.total_tokens, None);
            assert_eq!(partial.reasoning_tokens, None);
            let zero = parse(&json!({"usage":{"input_tokens":0,"output_tokens":0}})).unwrap();
            assert_eq!(zero.total_tokens, Some(0));
        }
    }

    #[test]
    fn malformed_counts_are_not_coerced_into_billable_usage() {
        for parse in [claude as fn(&Value) -> Option<UsageCounts>, codex] {
            for invalid in [json!(-1), json!(1.5), json!("100")] {
                assert!(parse(&json!({"usage":{"input_tokens":invalid,"output_tokens":20}})).is_none());
            }
        }
        assert!(claude(&json!({"usage":{"input_tokens":10,"cache_read_input_tokens":"100"}})).is_none());
        assert!(codex(&json!({"usage":{"input_tokens":10,"cached_input_tokens":-1}})).is_none());
    }

    #[test]
    fn keeps_u64_precision_and_does_not_saturate_overflow() {
        let large = u64::from(u32::MAX) + 9;
        for parse in [claude as fn(&Value) -> Option<UsageCounts>, codex] {
            let counts = parse(&json!({"usage":{"input_tokens":large,"output_tokens":1}})).unwrap();
            assert_eq!(counts.total_tokens, Some(large + 1));
            let counts = parse(&json!({"usage":{"input_tokens":u64::MAX,"output_tokens":1}})).unwrap();
            assert_eq!(counts.input_tokens, Some(u64::MAX));
            assert_eq!(counts.total_tokens, None);
        }
        let counts = claude(&json!({"usage":{
            "input_tokens":u64::MAX,"output_tokens":1,"cache_read_input_tokens":1
        }}))
        .unwrap();
        assert_eq!(counts.input_tokens, None);
        assert_eq!(counts.total_tokens, None);
        assert_eq!(counts.cache_read_tokens, Some(1));
    }
}
