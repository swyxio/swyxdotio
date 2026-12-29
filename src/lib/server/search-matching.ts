import { search as bm25Search, type Results } from '@orama/orama';
import {
	filterKeys,
	type Counts,
	type FilterKey,
	matchesFilter,
	mismatches,
	type Filters,
	type ParsedQuery
} from '../search-filters.ts';
import { normalizeSearch, type SearchResult } from '../site-search.js';
import {
	searchTerms,
	identifiers,
	searchWords,
	matchesWords,
	highlightTerm
} from '../search-terms.js';
import type { createSearchIndex } from './site-search.js';

type Catalog = ReturnType<typeof createSearchIndex>;
type Passage = Catalog['passages'][number];

export function lexicalHits(catalog: Catalog, text: string, answer = false) {
	const terms = searchTerms(normalizeSearch(text));
	function search(threshold: number, tolerance = 0) {
		// This index uses synchronous Orama components only.
		return (
			bm25Search(catalog.engine, {
				term: terms.join(' '),
				properties: ['title', 'heading', 'body', 'topics', 'path'],
				boost: { title: 10, heading: 4, topics: 3, body: 1, path: 1 },
				threshold,
				tolerance,
				limit: catalog.passages.length
			}) as Results<typeof catalog.engine>
		).hits;
	}
	const hits = search(0);
	// Typo tolerance must never turn a product version into another one.
	if (identifiers(normalizeSearch(text)).length) return hits;
	if (hits.length) return hits;
	if (answer || terms.length > 3) return search(1);
	return text.length > 4 ? search(0, 2) : hits;
}

// Escape user text before matching literal words/phrases. Separate fields with newlines
// so the end of a heading and the start of the body cannot form an exact phrase.
function literalPattern(text: string) {
	const [identifier] = identifiers(text);
	if (identifier && (identifier === text || 'v' + identifier === text))
		return new RegExp(highlightTerm(identifier), 'u');
	const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	return new RegExp('(?<![\\p{L}\\p{N}])' + escaped + '(?![\\p{L}\\p{N}])', 'u');
}

export function constraints(
	catalog: Catalog,
	query: Pick<ParsedQuery, 'excluded' | 'phrases' | 'excludedFilters'> & { text?: string }
) {
	// Hybrid results must also mention the product when a version is specified.
	const needle = normalizeSearch(query.text ?? '');
	const required = identifiers(needle).length ? searchWords(searchTerms(needle).join(' ')) : [];
	function hasIdentifiers(p: Passage) {
		if (!required.length) return true;
		const words = searchWords(p.searchable + ' ' + normalizeSearch(p.record.url));
		return matchesWords(words, required);
	}
	const phrases = query.phrases.map(literalPattern);
	const excluded = query.excluded.map(literalPattern);
	const rejected = new Set<string>();
	if (excluded.length)
		for (const p of catalog.passages) {
			if (excluded.some((pattern) => pattern.test(p.searchable))) rejected.add(p.record.id);
		}
	return {
		document: (record: SearchResult) =>
			!rejected.has(record.id) &&
			!query.excludedFilters.some(({ key, value }) => matchesFilter(record, key, value)),
		passage: (p: Passage) =>
			phrases.every((pattern) => pattern.test(p.searchable)) && hasIdentifiers(p)
	};
}

// Count each document once, ignoring only the facet being suggested.
export function applyFilters(records: SearchResult[], filters: Filters, years: string[]) {
	const counts = Object.fromEntries(filterKeys.map((key) => [key, Object.create(null)])) as Counts;
	function add(key: FilterKey, value?: string) {
		if (value) counts[key][value] = (counts[key][value] || 0) + 1;
	}
	const results = records.filter((record) => {
		const failed = mismatches(record, filters);
		if (failed.length > 1) return false;
		const only = failed[0];
		if (!only || only === 'type') add('type', record.type);
		if (!only || only === 'year') add('year', record.year);
		if (!only || only === 'source') add('source', record.source);
		if (!only || only === 'tag') for (const tag of record.tags) add('tag', tag);
		if (record.year)
			for (const year of years) {
				if ((!only || only === 'after') && record.year > year) add('after', year);
				if ((!only || only === 'before') && record.year < year) add('before', year);
			}
		return !only;
	});
	return { results, counts };
}
