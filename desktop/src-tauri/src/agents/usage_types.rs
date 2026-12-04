use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageCounts {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub candidate_output_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache_read_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache_write_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning_tokens: Option<u64>,
}

impl UsageCounts {
    pub(super) fn has_any(self) -> bool {
        self != Self::default()
    }

    pub(super) fn complete_sum(self, next: Self) -> Self {
        fn add(left: Option<u64>, right: Option<u64>) -> Option<u64> {
            left?.checked_add(right?)
        }
        Self {
            input_tokens: add(self.input_tokens, next.input_tokens),
            output_tokens: add(self.output_tokens, next.output_tokens),
            candidate_output_tokens: add(self.candidate_output_tokens, next.candidate_output_tokens),
            total_tokens: add(self.total_tokens, next.total_tokens),
            cache_read_tokens: add(self.cache_read_tokens, next.cache_read_tokens),
            cache_write_tokens: add(self.cache_write_tokens, next.cache_write_tokens),
            reasoning_tokens: add(self.reasoning_tokens, next.reasoning_tokens),
        }
    }
}

#[derive(Debug, Default)]
pub(super) struct RequestUsage {
    pub counts: Option<UsageCounts>,
    pub model: Option<String>,
}
