export interface NamedSearchItem {
	name?: string | null;
}

function getLoweredSearchResultName(item: NamedSearchItem): string {
	return item.name?.toLowerCase() || "";
}

function getExclusiveSearchPriority(leftMatches: boolean, rightMatches: boolean): number {
	if (leftMatches === rightMatches) return 0;
	return leftMatches ? -1 : 1;
}

function getExactSearchPriority(leftName: string, rightName: string, nameQuery: string): number {
	return getExclusiveSearchPriority(
		leftName === nameQuery,
		rightName === nameQuery,
	);
}

function getPrefixSearchPriority(leftName: string, rightName: string, nameQuery: string): number {
	return getExclusiveSearchPriority(
		leftName.startsWith(nameQuery),
		rightName.startsWith(nameQuery),
	);
}

function getSearchLengthPriority(leftName: string, rightName: string): number {
	if (leftName.length === rightName.length) return 0;
	return leftName.length - rightName.length;
}

function compareNameQueryResults(left: NamedSearchItem, right: NamedSearchItem, nameQuery: string): number {
	const leftName = getLoweredSearchResultName(left);
	const rightName = getLoweredSearchResultName(right);
	const exactPriority = getExactSearchPriority(leftName, rightName, nameQuery);
	if (exactPriority) return exactPriority;
	const prefixPriority = getPrefixSearchPriority(leftName, rightName, nameQuery);
	if (prefixPriority) return prefixPriority;
	const lengthPriority = getSearchLengthPriority(leftName, rightName);
	if (lengthPriority) return lengthPriority;
	return leftName.localeCompare(rightName);
}

function createNameQueryComparator(nameQuery: string) {
	return (left: NamedSearchItem, right: NamedSearchItem) =>
		compareNameQueryResults(left, right, nameQuery);
}

export function sortByNameQuery<T extends NamedSearchItem>(results: T[], nameQuery: string): void {
	if (!nameQuery) return;
	results.sort(createNameQueryComparator(nameQuery));
}
