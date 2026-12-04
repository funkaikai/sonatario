/** Local article identity is independent of title, path, and cloud document identity. */
export function parseArticleId(value: unknown): string | undefined {
	return typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(value) ? value : undefined
}

/** Legacy callers without a project writer remain unattributed. Never infer an ID from a path/title. */
export function articleUsageId(queue: { prepareArticleUsage?: (id: string) => Promise<string | undefined> }, job: { id: string; articleId?: string }): string | undefined | Promise<string | undefined> {
	const existing = parseArticleId(job.articleId)
	return existing ?? queue.prepareArticleUsage?.(job.id).then(parseArticleId)
}
