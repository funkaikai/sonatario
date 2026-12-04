//! 读取上游 CLI 已报告的计数，不分词、不估算费用或缺失维度。
//!
//! DSH 0.2.1-rc.2 (MIT), commit 687f282e8625c6b8d11ff58211a90524be2e4317:
//! packages/bundle/headless/src/json-stream.ts:195-226,278-285;
//! packages/llm/llm/src/types.ts (TokenUsage); upstream already folds retry attempts.
//! Gemini CLI (Apache-2.0), Copyright 2025 Google LLC, commit
//! d2d10b90a3213704c77c31b58cbb5669cfdadecd:
//! packages/core/src/output/stream-json-formatter.ts:43-85 and
//! packages/core/src/telemetry/uiTelemetry.ts:305-320.
//! OpenCode (MIT), Copyright (c) 2025 opencode, commit
//! cb0fa62ee47943812be69f186ad52922e2c1d126:
//! packages/core/src/session/usage.ts:11-18,30-33 and
//! packages/cli/src/run/noninteractive.ts:463-466,507-510.
//! OpenCode field-reader mapping adapted from CC Switch (MIT), Copyright (c)
//! 2025 Jason Young, commit 7c67cd13c1b87a8ceb0bbe0a1dfec2104df412fa,
//! src-tauri/src/services/session_usage_opencode.rs:427-445,529-531.
//! Unlike that historical database reader, absent dimensions remain absent here.

use super::usage_types::UsageCounts;
use serde_json::Value;

// CLI counters originate in JavaScript; integers above this limit are not exact.
const MAX_EXACT: u64 = 9_007_199_254_740_991;

fn count(value: &Value, name: &str) -> Option<u64> {
    value.get(name)?.as_u64().filter(|value| *value <= MAX_EXACT)
}

fn valid_fields(value: &Value, names: &[&str]) -> bool {
    names
        .iter()
        .all(|name| value.get(name).is_none() || count(value, name).is_some())
}

fn add(left: Option<u64>, right: Option<u64>) -> Option<u64> {
    left?.checked_add(right?).filter(|value| *value <= MAX_EXACT)
}

fn subtract(left: Option<u64>, right: Option<u64>) -> Option<u64> {
    left?.checked_sub(right?)
}

fn present(counts: UsageCounts) -> Option<UsageCounts> {
    counts.has_any().then_some(counts)
}

/// One official headless `status/step_end` sample, already summed across attempts.
pub(super) fn dsh(value: &Value) -> Option<UsageCounts> {
    let usage = value.get("usage")?;
    usage.as_object()?;
    if !valid_fields(
        usage,
        &[
            "inputTokens",
            "outputTokens",
            "cacheReadTokens",
            "cacheWriteTokens",
            "reasoningTokens",
            "totalTokens",
        ],
    ) {
        return None;
    }
    let uncached = count(usage, "inputTokens");
    let output = count(usage, "outputTokens");
    let read = count(usage, "cacheReadTokens");
    let write = count(usage, "cacheWriteTokens");
    let reasoning = count(usage, "reasoningTokens");
    let reported_total = count(usage, "totalTokens");
    let buckets_input = add(add(uncached, read), write);
    let total = reported_total.or_else(|| add(buckets_input, output));
    let input = subtract(total, output).or(buckets_input);
    let known_input = [uncached, read, write]
        .into_iter()
        .flatten()
        .try_fold(0u64, |sum, item| sum.checked_add(item));

    // Reject contradictory provider counters; do not silently repair them.
    if matches!((total, output), (Some(t), Some(o)) if o > t)
        || matches!((input, uncached), (Some(i), Some(u)) if u > i)
        || matches!((input, read), (Some(i), Some(r)) if r > i)
        || matches!((input, write), (Some(i), Some(w)) if w > i)
        || matches!((input, known_input), (Some(i), Some(known)) if known > i)
        || matches!((input, buckets_input), (Some(i), Some(b)) if i != b)
        || matches!((output, reasoning), (Some(o), Some(r)) if r > o)
    {
        return None;
    }
    present(UsageCounts {
        input_tokens: input,
        output_tokens: output,
        total_tokens: total,
        cache_read_tokens: read,
        cache_write_tokens: write,
        reasoning_tokens: reasoning,
        candidate_output_tokens: None,
    })
}

/// One stream-json `result.stats` process/session aggregate, not a per-message delta.
pub(super) fn gemini(value: &Value) -> Option<UsageCounts> {
    let stats = value.get("stats")?;
    stats.as_object()?;
    if !valid_fields(stats, &["input_tokens", "output_tokens", "total_tokens", "cached"]) {
        return None;
    }
    let input = count(stats, "input_tokens");
    let candidates = count(stats, "output_tokens");
    let total = count(stats, "total_tokens");
    let read = count(stats, "cached");
    if matches!((input, read), (Some(i), Some(r)) if r > i)
        || matches!((total, input), (Some(t), Some(i)) if i > t)
        || matches!((total, add(input, candidates)), (Some(t), Some(known)) if known > t)
    {
        return None;
    }
    // The official simplified formatter drops thoughts and tool prompt counts.
    // A remainder cannot be labelled reasoning/output. Keep visible output apart.
    let output = match (total, add(input, candidates)) {
        (Some(t), Some(known)) if t == known => candidates,
        _ => None,
    };
    present(UsageCounts {
        input_tokens: input,
        output_tokens: output,
        total_tokens: total,
        cache_read_tokens: read,
        cache_write_tokens: None,
        reasoning_tokens: None,
        candidate_output_tokens: candidates,
    })
}

/// OpenCode `step_finish.part.tokens`: fresh input, visible output, separate caches/reasoning.
pub(super) fn opencode(value: &Value) -> Option<UsageCounts> {
    let tokens = value.get("part")?.get("tokens")?;
    tokens.as_object()?;
    if !valid_fields(tokens, &["input", "output", "reasoning"])
        || tokens
            .get("cache")
            .is_some_and(|cache| !cache.is_object() || !valid_fields(cache, &["read", "write"]))
    {
        return None;
    }
    let uncached = count(tokens, "input");
    let visible = count(tokens, "output");
    let reasoning = count(tokens, "reasoning");
    let read = tokens.get("cache").and_then(|cache| count(cache, "read"));
    let write = tokens.get("cache").and_then(|cache| count(cache, "write"));
    let input = add(add(uncached, read), write);
    let output = add(visible, reasoning);
    // Upstream total semantics have varied across providers. Sum only complete
    // disjoint normalized buckets; do not assume an optional `tokens.total` fits.
    present(UsageCounts {
        input_tokens: input,
        output_tokens: output,
        total_tokens: add(input, output),
        cache_read_tokens: read,
        cache_write_tokens: write,
        reasoning_tokens: reasoning,
        candidate_output_tokens: visible,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn dsh_disjoint_buckets_include_cache_and_do_not_add_reasoning_twice() {
        let result = dsh(&json!({"usage": {"inputTokens": 100, "outputTokens": 40,
            "cacheReadTokens": 200, "cacheWriteTokens": 10, "reasoningTokens": 15,
            "totalTokens": 350}}))
        .unwrap();
        assert_eq!(result.input_tokens, Some(310));
        assert_eq!(result.output_tokens, Some(40));
        assert_eq!(result.total_tokens, Some(350));
        assert_eq!(result.reasoning_tokens, Some(15));
    }

    #[test]
    fn dsh_exact_total_can_resolve_input_without_fabricating_missing_cache_buckets() {
        let result = dsh(&json!({"usage": {"inputTokens": 100, "outputTokens": 40,
            "totalTokens": 340}}))
        .unwrap();
        assert_eq!(result.input_tokens, Some(300));
        assert_eq!(result.cache_read_tokens, None);
        assert_eq!(result.cache_write_tokens, None);
        let partial = dsh(&json!({"usage": {"inputTokens": 100, "outputTokens": 40}})).unwrap();
        assert_eq!(partial.input_tokens, None);
        assert_eq!(partial.total_tokens, None);
        assert_eq!(partial.output_tokens, Some(40));
    }

    #[test]
    fn dsh_derives_totals_only_from_all_reported_buckets() {
        let result = dsh(&json!({"usage": {"inputTokens": 100, "outputTokens": 40,
            "cacheReadTokens": 0, "cacheWriteTokens": 0}}))
        .unwrap();
        assert_eq!(result.total_tokens, Some(140));
        assert_eq!(result.input_tokens, Some(100));
        for bad in [
            json!({"inputTokens":100,"outputTokens":40,"totalTokens":30}),
            json!({"inputTokens":100,"outputTokens":40,"totalTokens":140,"cacheReadTokens":20,"cacheWriteTokens":0}),
            json!({"inputTokens":100,"outputTokens":40,"reasoningTokens":50}),
            json!({"inputTokens":90,"cacheReadTokens":90,"outputTokens":40,"totalTokens":140}),
        ] {
            assert!(dsh(&json!({"usage":bad})).is_none());
        }
    }

    #[test]
    fn gemini_caches_are_a_subset_and_hidden_remainder_is_not_guessed() {
        let result = gemini(&json!({"stats": {"input_tokens": 100, "output_tokens": 20,
            "total_tokens": 150, "cached": 60, "input": 40}}))
        .unwrap();
        assert_eq!(result.input_tokens, Some(100));
        assert_eq!(result.candidate_output_tokens, Some(20));
        assert_eq!(result.output_tokens, None);
        assert_eq!(result.reasoning_tokens, None);
        assert_eq!(result.total_tokens, Some(150));
        assert_eq!(result.cache_read_tokens, Some(60));
        assert_eq!(result.cache_write_tokens, None);
    }

    #[test]
    fn gemini_complete_equal_total_proves_candidates_are_all_output() {
        let result = gemini(&json!({"stats": {"input_tokens": 100, "output_tokens": 20,
            "total_tokens": 120, "cached": 0}}))
        .unwrap();
        assert_eq!(result.output_tokens, Some(20));
        assert_eq!(result.reasoning_tokens, None);
        let absent = gemini(&json!({"stats": {"input_tokens": 100, "output_tokens": 20}})).unwrap();
        assert_eq!(absent.output_tokens, None);
        assert_eq!(absent.cache_read_tokens, None);
    }

    #[test]
    fn opencode_matches_upstream_and_cc_switch_bucket_semantics() {
        let result = opencode(&json!({"part": {"tokens": {"input": 3272, "output": 29,
            "reasoning": 419, "cache": {"read": 52480, "write": 20}}}}))
        .unwrap();
        assert_eq!(result.input_tokens, Some(55772));
        assert_eq!(result.output_tokens, Some(448));
        assert_eq!(result.candidate_output_tokens, Some(29));
        assert_eq!(result.total_tokens, Some(56220));
        assert_eq!(result.reasoning_tokens, Some(419));
    }

    #[test]
    fn opencode_missing_fields_never_turn_into_zero_or_use_ambiguous_total() {
        let result = opencode(&json!({"part": {"tokens": {"input": 100, "output": 20,
            "total": 120}}}))
        .unwrap();
        assert_eq!(result.input_tokens, None);
        assert_eq!(result.output_tokens, None);
        assert_eq!(result.total_tokens, None);
        assert_eq!(result.candidate_output_tokens, Some(20));
        assert_eq!(result.reasoning_tokens, None);
    }

    #[test]
    fn explicit_zero_is_usage_but_missing_or_malformed_counts_are_not() {
        assert!(dsh(&json!({})).is_none());
        assert!(gemini(&json!({"stats": {}})).is_none());
        assert!(opencode(&json!({"part": {"tokens": {}}})).is_none());
        assert!(dsh(&json!({"usage": {"outputTokens": -1}})).is_none());
        assert!(gemini(&json!({"stats": {"output_tokens": 0.5}})).is_none());
        assert!(gemini(&json!({"stats": {"input_tokens": 1, "output_tokens": "2"}})).is_none());
        assert!(opencode(&json!({"part": {"tokens": {"output": 1, "cache": {"read": -2}}}})).is_none());
        assert!(dsh(&json!({"usage": {"outputTokens": MAX_EXACT + 1}})).is_none());
        let zero = dsh(&json!({"usage": {"inputTokens": 0, "outputTokens": 0,
            "cacheReadTokens": 0, "cacheWriteTokens": 0}}))
        .unwrap();
        assert_eq!(zero.total_tokens, Some(0));
        assert_eq!(zero.input_tokens, Some(0));
    }
}
