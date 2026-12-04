# Agent Token usage

Show usage for successful Sonatario calls in Settings → AI Assistant, grouped by the Agent that ran the request. Show the latest request and cumulative usage. A request keeps its Agent when the default selection changes. Existing CLI history and provider account quota are outside the scope.

Use CC Switch’s MIT-licensed usage parsing rules and official Agent event schemas. Read provider-reported counts through existing CLI output without changing tool permissions or session persistence. Read the Anthropic-compatible usage field from Sonatario’s existing independent DSH search request when returned. Preserve reported zeroes and distinguish unavailable results. Each Agent shows the cache and reasoning dimensions its provider reports, when available. Totals include cached input; reasoning already reported within output is a breakdown. A cumulative field is available only if supported by every counted request in that range.

Persist one bounded aggregate per Agent, with the latest request timestamp and optional model. Store no prompts, answers, transcripts, or credentials. A write failure leaves the Agent’s response usable. Keep upstream license notices in the distributed app.
