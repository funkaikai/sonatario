export const DEFAULT_CLOUD_CONCURRENCY = 3
export const MAX_CLOUD_CONCURRENCY = 8

export function cloudConcurrency(value: unknown): number {
	return typeof value === 'number' && Number.isFinite(value)
		? Math.max(1, Math.min(MAX_CLOUD_CONCURRENCY, Math.trunc(value)))
		: DEFAULT_CLOUD_CONCURRENCY
}
