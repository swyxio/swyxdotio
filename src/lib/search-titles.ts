import { readArticles, saveArticles } from './search-articles.ts';
import { searchWords, specificTerm, matchesWords, releaseRank } from './search-terms.js';
import { matchesFilter, mismatches, type ParsedQuery } from './search-filters.ts';
import { exactDestination, normalizeSearch, type SearchResult } from './site-search.js';

export type SearchTitle = Omit<SearchResult, 'snippet'> & { aliases?: string[] };
let pending: Promise<SearchTitle[]> | undefined;
let expires = 0;

// Keep the synchronous path available on the very first keystroke, even if full
// search is offline. Only the public projection is held, never bodies or queries.
let ready: SearchTitle[] = [];
export const localTitles = () => (Date.now() < expires ? ready : []);
const index = new WeakMap<SearchTitle, { title: string; words: string[] }>();
function indexTitle(result: SearchTitle) {
	let entry = index.get(result);
	if (!entry) {
		const title = normalizeSearch(result.title);
		const slug = result.url.startsWith('/') ? result.url.slice(1).split(/[?#]/)[0] : '';
		entry = { title, words: searchWords(title + ' ' + normalizeSearch(slug)) };
		index.set(result, entry);
	}
	return entry;
}

// Fetch the public metadata after critical page work. Keep intent-only
// loading for constrained connections, hidden tabs and older browsers.
export function warmTitles(generation = '') {
	const network = (
		navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }
	).connection;
	if (!window.requestIdleCallback || network?.saveData || /2g/.test(network?.effectiveType ?? ''))
		return;
	const id = window.requestIdleCallback(() => {
		if (document.visibilityState === 'visible') void loadTitles(generation);
	});
	return () => window.cancelIdleCallback(id);
}

// Start on search intent. Reopening the dialog shares even an in-flight request.
export function loadTitles(generation = ''): Promise<SearchTitle[]> {
	if (pending && Date.now() < expires) return pending;
	ready = readArticles(generation);
	expires = Date.now() + 60_000;
	const request: Promise<SearchTitle[]> = fetch('/api/search/titles', { cache: 'no-cache' })
		.then(async (response) => {
			if (!response.ok) throw new Error('Titles unavailable');
			const items = (await response.json()) as SearchTitle[];
			if (!Array.isArray(items)) throw new Error('Invalid titles');
			if (pending !== request) return ready;
			for (const item of items) indexTitle(item);
			const published = response.headers.get('X-Search-Generation');
			if (published) saveArticles(items, published);
			ready = items;
			return items;
		})
		.catch(() => {
			if (pending === request) pending = undefined;
			return ready;
		});
	pending = request;
	return request;
}

export function matchTitles(titles: SearchTitle[], query: ParsedQuery): SearchResult[] {
	const q = normalizeSearch(query.text);
	// Quoted phrases and exclusions can require reading the article.
	if (query.error || q.length < 2 || query.phrases.length || query.excluded.length) return [];
	const terms = searchWords(q);
	const technical = terms.some(specificTerm);
	const alias = q.replace(/^\//, '').replace(/\/$/, '').replaceAll(' ', '-');
	if (!terms.length) return [];
	const ranked: { result: SearchTitle; rank: number }[] = [];
	for (const result of titles) {
		const { title, words } = indexTitle(result);
		const exact = exactDestination(result, q) || result.aliases?.includes(alias);
		// Avoid partial words like “maintain” outranking AI articles.
		if (!exact && !matchesWords(words, terms)) continue;
		if (mismatches(result, query.filters).length) continue;
		if (query.excludedFilters.some(({ key, value }) => matchesFilter(result, key, value))) continue;
		// Prefer the original article to an identically named interview.
		const rank = exact
			? Number(!result.url.startsWith('/'))
			: technical
				? 2 + releaseRank(result.url, title, terms)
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
