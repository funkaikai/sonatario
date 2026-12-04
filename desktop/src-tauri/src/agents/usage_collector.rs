use super::{
    types::AgentId,
    usage_cc_switch, usage_native,
    usage_types::{RequestUsage, UsageCounts},
};
use serde_json::Value;
use std::collections::HashSet;

#[derive(Default)]
pub(super) struct UsageCollector {
    counts: Option<UsageCounts>,
    missing_step: bool,
    model: Option<String>,
    multiple_models: bool,
    dsh_steps: HashSet<(u64, u64)>,
    opencode_steps: HashSet<String>,
}

impl UsageCollector {
    pub(super) fn observe(&mut self, agent: AgentId, kind: &str, event: &Value) {
        let model = match (agent, kind) {
            (AgentId::Claude, "system") if event["subtype"] == "init" => event["model"].as_str(),
            (AgentId::Claude, "assistant") => event["message"]["model"].as_str(),
            (AgentId::Claude, "result") if event["modelUsage"].is_object() => {
                self.multiple_models = event["modelUsage"].as_object().is_some_and(|models| models.len() > 1);
                usage_cc_switch::claude_single_model(event)
            }
            (AgentId::Gemini, "init") => event["model"].as_str(),
            (AgentId::Gemini, "result") => {
                let models = event["stats"]["models"].as_object();
                self.multiple_models = models.is_some_and(|models| models.len() > 1);
                models
                    .filter(|models| models.len() == 1)
                    .and_then(|models| models.keys().next())
                    .map(String::as_str)
            }
            _ => None,
        };
        if let Some(model) = model.filter(|model| !model.is_empty() && model.len() <= 256 && !model.chars().any(char::is_control))
        {
            self.model = Some(model.to_owned());
        }
        match (agent, kind) {
            (AgentId::Claude, "result") => self.counts = usage_cc_switch::claude(event),
            (AgentId::Codex, "turn.completed") => self.counts = usage_cc_switch::codex(event),
            (AgentId::Gemini, "result") => self.counts = usage_native::gemini(event),
            (AgentId::Dsh, "status") if event["phase"] == "step_end" => {
                match event["turn"].as_u64().zip(event["step"].as_u64()) {
                    Some(key) if self.dsh_steps.insert(key) => self.add_step(usage_native::dsh(event)),
                    None => self.missing_step = true,
                    _ => (),
                }
            }
            (AgentId::Opencode, "step_finish" | "step-finish") => {
                match event["part"]["id"].as_str().filter(|id| !id.is_empty() && id.len() <= 256) {
                    Some(id) if self.opencode_steps.insert(id.to_owned()) => self.add_step(usage_native::opencode(event)),
                    None => self.missing_step = true,
                    _ => (),
                }
            }
            _ => (),
        }
    }

    fn add_step(&mut self, counts: Option<UsageCounts>) {
        match counts {
            Some(counts) => self.counts = Some(self.counts.map_or(counts, |sum| sum.complete_sum(counts))),
            None => self.missing_step = true,
        }
    }

    pub(super) fn finish(self, requested_model: &str, default_model: Option<&str>) -> RequestUsage {
        let requested_model = requested_model.trim();
        let model = if self.multiple_models {
            None
        } else {
            self.model.or_else(|| {
                if requested_model.is_empty() {
                    default_model
                } else {
                    Some(requested_model)
                }
                .map(str::to_owned)
            })
        };
        RequestUsage {
            counts: self.counts.filter(|counts| !self.missing_step && counts.has_any()),
            model,
        }
    }
}
