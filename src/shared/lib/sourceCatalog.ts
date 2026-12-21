interface SourceEntry {
	source: string;
	name: string;
}

const catalog = new Map<string, SourceEntry>();

export function setSourceCatalog(entries: SourceEntry[]) {
	catalog.clear();
	for (const entry of entries) {
		catalog.set(entry.source.trim().toUpperCase(), entry);
	}
}

export function lookupSource(code: string) {
	return catalog.get(code.toUpperCase());
}
