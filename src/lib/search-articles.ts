import { isBlogSlug } from './slug.js';
import type { SearchTitle } from './search-titles.ts';

const key = 'swyx:article-titles:v1';
const minute = 60_000;

// Store only public, local article metadata. Reconstruct hrefs from validated
// slugs, never a URL, HTML, query, or snippet taken from persistent storage.
export function saveArticles(items: SearchTitle[], generation: string) {
	try {
		const rows = items.flatMap(({ type, url, title, date, tags, aliases }) =>
			type === 'article' && url.startsWith('/') && isBlogSlug(url.slice(1).toLowerCase())
				? [[url.slice(1), title, date ?? '', tags, aliases ?? []]]
				: []
		);
		localStorage.setItem(key, JSON.stringify({ generation, at: Date.now(), rows }));
	} catch {
		// Private browsing, quota and storage policy must never break search.
	}
}

export function readArticles(generation: string): SearchTitle[] {
	try {
		const stored = localStorage.getItem(key);
		if (!stored || stored.length > 512_000) return [];
		const { at, rows, generation: saved } = JSON.parse(stored);
		const age = Date.now() - at;
		if (
			!Number.isFinite(at) ||
			age < 0 ||
			age >= (generation ? 60 : 1) * minute ||
			(generation && saved !== generation) ||
			!Array.isArray(rows)
		)
			return [];
		const result: SearchTitle[] = [];
		for (const row of rows) {
			if (!Array.isArray(row)) return [];
			const [slug, title, date, tags, aliases] = row;
			if (
				typeof slug !== 'string' ||
				!isBlogSlug(slug.toLowerCase()) ||
				typeof title !== 'string' ||
				typeof date !== 'string' ||
				!Array.isArray(tags) ||
				!Array.isArray(aliases) ||
				![...tags, ...aliases].every((t) => typeof t === 'string')
			)
				return [];
			result.push({
				id: 'article:/' + slug,
				url: '/' + slug,
				type: 'article',
				title,
				date,
				year: date.slice(0, 4),
				source: 'swyx.io',
				tags,
				aliases
			});
		}
		return result;
	} catch {
		return [];
	}
}
