import { matchesFilter, mismatches, type ParsedQuery } from './search-filters.ts';
import { exactDestination, normalizeSearch, type SearchResult } from './site-search.js';

export type SearchTitle = Omit<SearchResult, 'snippet'>;
let pending: Promise<SearchTitle[]> | undefined;
let expires = 0;

// Start on search intent. Reopening the dialog shares even an in-flight request.
export function loadTitles(): Promise<SearchTitle[]> {
	if (!pending || Date.now() >= expires) {
		expires = Date.now() + 60_000;
		pending = fetch('/api/search/titles')
			.then((response) => {
				if (!response.ok) throw new Error('Titles unavailable');
				return response.json();
			})
			.catch(() => {
				pending = undefined;
				return [];
			});
	}
	return pending;
}

export function matchTitles(titles: SearchTitle[], query: ParsedQuery): SearchResult[] {
	const q = normalizeSearch(query.text);
	// Quoted phrases and exclusions can require reading the article.
	if (query.error || q.length < 2 || query.phrases.length || query.excluded.length) return [];
	const terms = q.split(/\s+/);
	const ranked: { result: SearchTitle; rank: number }[] = [];
	for (const result of titles) {
		const title = normalizeSearch(result.title);
		const exact = exactDestination(result, q);
		// Avoid partial words like “maintain” outranking AI articles.
		if (!exact) {
			const words = title.split(/[^\p{L}\p{N}]+/u);
			if (
				!terms.every(
					(term) => words.some((word) => word.startsWith(term)) || title.startsWith(term)
				)
			)
				continue;
		}
		if (mismatches(result, query.filters).length) continue;
		if (query.excludedFilters.some(({ key, value }) => matchesFilter(result, key, value))) continue;
		// Prefer the original article to an identically named interview.
		const rank = exact
			? Number(!result.url.startsWith('/'))
			: title.startsWith(q)
				? 2
				: title.includes(q)
					? 3
					: 4;
		ranked.push({ result, rank });
	}
	return ranked
		.sort((a, b) => a.rank - b.rank)
		.slice(0, 8)
		.map(({ result }) => ({ ...result, snippet: '' }));
}
