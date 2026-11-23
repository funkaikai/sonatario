/** Shared visibility boundary for the document column and its process graph. */
export interface SessionViewInput {
	queue?: { selectedJob?: unknown }
	panel?: string
	recording?: { isRecording?: boolean }
	realtime?: { starting?: boolean; finalizing?: boolean }
	savingRecording?: boolean
}

export function shouldShowComposer(input: SessionViewInput): boolean {
	return input.panel === 'record' || Boolean(input.recording?.isRecording)
		|| Boolean(input.realtime?.starting) || Boolean(input.realtime?.finalizing)
		|| Boolean(input.savingRecording) || !input.queue?.selectedJob
}
