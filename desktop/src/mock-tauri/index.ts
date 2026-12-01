import { installRuntime } from './runtime'
import { pluginHandlers } from './handlers/plugins'
import { pathHandlers } from './handlers/path'
import { serverHandlers } from './handlers/server'
import { mediaMiscHandlers } from './handlers/media-misc'
import { handoffHandlers } from './handlers/handoff'
import { agentHandlers } from './handlers/agents'
import { privateCodexHandlers } from './handlers/private-codex'
import { cloudAsrHandlers } from './handlers/cloud-asr'
import { realtimeAsrHandlers } from './handlers/realtime-asr'
import { mediaProxyHandlers } from './handlers/media-proxy'
import { contentShareHandlers } from './handlers/content-share'
import { mediaPlanningSkillHandlers } from './handlers/media-planning-skill'

// Commands with no dedicated handler group.
const extraHandlers = {
	keepawake_start: () => undefined,
	keepawake_stop: () => undefined,
}

// Entry point for browser mock mode. Must run before any app module is imported
// (some modules call Tauri APIs at import time).
export function installMockTauri() {
	installRuntime({ ...pluginHandlers, ...pathHandlers, ...serverHandlers, ...mediaMiscHandlers, ...handoffHandlers, ...agentHandlers, ...privateCodexHandlers, ...cloudAsrHandlers, ...realtimeAsrHandlers, ...mediaProxyHandlers, ...contentShareHandlers, ...mediaPlanningSkillHandlers, ...extraHandlers })
}
