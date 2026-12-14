export interface AiChangeResource {
	before?: unknown;
	after?: unknown;
}

export interface AiChangeSummary {
	added: number;
	deleted: number;
	modified: number;
	total: number;
}

export function buildAiChangeSummary(resources: unknown = []): AiChangeSummary {
	const list = Array.isArray(resources) ? (resources as AiChangeResource[]) : [];
	return list.reduce<AiChangeSummary>(
		(summary, resource) => {
			if (resource.before === null && resource.after !== null) {
				summary.added += 1;
			} else if (resource.before !== null && resource.after === null) {
				summary.deleted += 1;
			} else {
				summary.modified += 1;
			}
			summary.total += 1;
			return summary;
		},
		{ added: 0, deleted: 0, modified: 0, total: 0 },
	);
}
