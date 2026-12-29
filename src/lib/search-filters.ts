import { normalizeSearch, SEARCH_TYPES, type SearchResult } from './site-search.js';

export const facets = {
	type: { label: 'Content', empty: 'Everything' },
	year: { label: 'Year', empty: 'Any year' },
	tag: { label: 'Topic', empty: 'Any topic' },
	source: { label: 'Source', empty: 'All sources' }
};
export type Facet = keyof typeof facets;
export const facetKeys = Object.keys(facets) as Facet[];
export const filterKeys = [...facetKeys, 'after', 'before'] as const;
export type FilterKey = (typeof filterKeys)[number];
export type Filters = Record<FilterKey, string>;
export type Counts = Record<FilterKey, Record<string, number>>;
export type Vocabulary = { years: string[]; tags: string[]; sources: string[]; counts?: Counts };
type Token = { key: FilterKey; value: string; start: number; end: number; error: string };
export const examples = ['react type:podcast', '"learn in public"', 'AI after:2023 -crypto'];
export const maxQuery = 120;
export const maxInput = 360;

type FilterFields = Pick<SearchResult, 'type' | 'year' | 'tags' | 'source' | 'date'>;

export function matchesFilter(record: FilterFields, key: FilterKey, value: string) {
	if (!value || (key === 'type' && value === 'all')) return true;
	if (key === 'tag') return record.tags.includes(value);
	if (key === 'after' || key === 'before') {
		const date = value.length === 4 ? record.year : record.date?.slice(0, 10);
		return !!record.year && !!date && (key === 'after' ? date > value : date < value);
	}
	return record[key] === value;
}

export function mismatches(record: FilterFields, filters: Filters) {
	return filterKeys.filter((key) => !matchesFilter(record, key, filters[key]));
}

function invalidRange({ after, before }: Filters) {
	return (
		after &&
		before &&
		(after.length === 4 ? after + '-12-31' : after) >=
			(before.length === 4 ? before + '-01-01' : before)
	);
}

function options(key: FilterKey, vocabulary?: Vocabulary) {
	if (key === 'type') return SEARCH_TYPES.slice(1).map(([value]) => value);
	if (key === 'tag') return vocabulary?.tags;
	if (key === 'source') return vocabulary?.sources;
	return vocabulary?.years;
}

function validDate(value: string) {
	if (/^\d{4}$/.test(value)) return true;
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
	const date = new Date(value);
	return Number.isFinite(+date) && date.toISOString().startsWith(value);
}

function validate(key: FilterKey, value: string, vocabulary?: Vocabulary) {
	if (!value) return `Choose a ${key} value.`;
	if (key === 'after' || key === 'before') return validDate(value) ? '' : 'Use YYYY or YYYY-MM-DD.';
	if (key === 'year' && !/^\d{4}$/.test(value)) return 'Enter a four-digit year.';
	if ((key === 'tag' && value.length > 80) || (key === 'source' && value.length > 100))
		return `The ${key} value is too long.`;
	const choices = options(key, vocabulary);
	return choices?.length && !choices.includes(value) ? `Unknown ${key} “${value}”.` : '';
}

export function formatFilter(key: FilterKey, value: string) {
	return key + ':' + (/\s|"/.test(value) ? JSON.stringify(value) : value);
}

function active(key: FilterKey, value: string) {
	return value && !(key === 'type' && value === 'all');
}

export function formatQuery(data: Filters & { q: string }) {
	return [
		data.q,
		...filterKeys.filter((key) => active(key, data[key])).map((key) => formatFilter(key, data[key]))
	]
		.filter(Boolean)
		.join(' ');
}

export function queryParams(data: Filters & { q: string }) {
	const params = new URLSearchParams({ q: data.q });
	for (const key of filterKeys) if (active(key, data[key])) params.set(key, data[key]);
	return params;
}

// Keep phrases and exclusions in q so copying a results URL preserves the syntax.
// Positive filters use their own parameters for the existing GET form and archive.
const tokenPattern = new RegExp(
	String.raw`(?<!\S)(?=\S)(-?)(?:(${filterKeys.join('|')}):)?("(?:\\.|[^"\\])*"?|\S*)`,
	'gi'
);
export function parseQuery(raw: string, vocabulary?: Vocabulary) {
	const filters: Filters = { type: 'all', year: '', tag: '', source: '', after: '', before: '' };
	const tokens: Token[] = [];
	const phrases: string[] = [],
		excluded: string[] = [];
	const excludedFilters: { key: FilterKey; value: string }[] = [];
	const words: string[] = [],
		terms: string[] = [];
	let error = '';
	for (const match of raw.matchAll(tokenPattern)) {
		const [whole, minus, field, literal] = match;
		const key = field?.toLowerCase() as FilterKey | undefined;
		const quoted = literal.startsWith('"');
		let value = literal,
			issue = '';
		if (quoted) {
			try {
				value = JSON.parse(literal);
			} catch {
				issue = 'Close the quotation marks.';
			}
			if (!value.trim()) issue = 'Enter a phrase between the quotes.';
		}
		if (key) {
			value = key === 'tag' ? normalizeSearch(value) : value.toLowerCase();
			issue ||= validate(key, value, vocabulary);
			if (minus) excludedFilters.push({ key, value });
			else {
				if (tokens.some((t) => t.key === key)) issue = `Use only one ${key} filter.`;
				if (!issue) filters[key] = value;
				tokens.push({
					key,
					value,
					start: match.index,
					end: match.index + whole.length,
					error: issue
				});
			}
		} else if (minus && value) excluded.push(normalizeSearch(value));
		else {
			if (quoted) phrases.push(normalizeSearch(value));
			terms.push(quoted ? value : whole);
		}
		if (!key || minus) words.push(whole);
		error ||= issue;
	}
	const q = words.join(' ');
	if (raw.length > maxInput) error = 'Shorten the search or remove a filter.';
	if (q.length > maxQuery) error = `Use up to ${maxQuery} characters of search text.`;
	if (!error && invalidRange(filters)) error = 'The start date must come before the end date.';
	const params = queryParams({ q, ...filters });
	return {
		raw,
		q,
		filters,
		tokens,
		error,
		params,
		text: terms.join(' '),
		phrases,
		excluded,
		excludedFilters
	};
}

// Server entry point. Validate explicit parameters independently of the search syntax.
export function readQuery(params: URLSearchParams) {
	const q = (params.get('q') || '').trim();
	if (q.length > maxInput) throw new Error('Query too long');
	const query = parseQuery(q);
	if (query.error) throw new Error(query.error);
	for (const key of filterKeys) {
		const value = params.get(key);
		if (!value || !active(key, value)) continue;
		const normalized = key === 'tag' ? normalizeSearch(value) : value.toLowerCase();
		if (
			params.getAll(key).length > 1 ||
			query.tokens.some((t) => t.key === key) ||
			validate(key, normalized)
		)
			throw new Error('Invalid search filter');
		query.filters[key] = normalized;
	}
	if (invalidRange(query.filters)) throw new Error('Invalid date range');
	const { text, phrases, excluded, excludedFilters } = query;
	return { q: query.q, ...query.filters, terms: { text, phrases, excluded, excludedFilters } };
}

export type ParsedQuery = ReturnType<typeof parseQuery>;
export function setFilter(query: ParsedQuery, key: FilterKey, value: string) {
	const next = active(key, value) ? formatFilter(key, value) : '';
	const token = query.tokens.find((t) => t.key === key);
	if (!token) return [query.raw.trimEnd(), next].filter(Boolean).join(' ');
	return (query.raw.slice(0, token.start) + next + query.raw.slice(token.end)).trim();
}

export function activeFilter(query: ParsedQuery, caret: number) {
	return query.tokens.find((t) => caret > t.start + t.key.length && caret <= t.end);
}

// Do not refetch while the user types a prefix within the same filter.
export function suggestionContext(query: ParsedQuery, caret: number) {
	const token = activeFilter(query, caret);
	if (!token || (token.key === 'type' && !token.error && caret === token.end)) return '';
	const params = new URLSearchParams(query.params);
	params.delete(token.key);
	return '/api/search?facets=1&limit=1&' + params;
}

export function completions(query: ParsedQuery, caret: number, vocabulary?: Vocabulary) {
	const { raw, tokens } = query;
	const token = activeFilter(query, caret);
	if (token) {
		const { key, start, end } = token;
		const prefix = normalizeSearch(raw.slice(start + key.length + 1, caret).replace(/^"|"$/g, ''));
		const values = options(key, vocabulary) || [];
		if (
			caret === end &&
			(values.includes(token.value) || (!token.error && (key === 'after' || key === 'before')))
		)
			return;
		const counts = vocabulary?.counts?.[key];
		const candidates = values.filter((v) => v.startsWith(prefix));
		const count = (value: string) => (counts && Object.hasOwn(counts, value) ? counts[value] : 0);
		if (counts) candidates.sort((a, b) => count(b) - count(a));
		const items = candidates.slice(0, 8).map((v) => formatFilter(key, v));
		if (items.length)
			return {
				start,
				end,
				items,
				isKey: false,
				...(counts && { counts: candidates.slice(0, 8).map(count) })
			};
		return;
	}
	const prefix = raw
		.slice(0, caret)
		.match(/(?:^|\s)([a-z]{2,})$/i)?.[1]
		.toLowerCase();
	if (!prefix || (raw[caret] && !/\s/.test(raw[caret]))) return;
	const items = filterKeys
		.filter((key) => key.startsWith(prefix) && !tokens.some((t) => t.key === key))
		.map((key) => key + ':');
	if (items.length)
		return { start: caret - prefix.length, end: caret, items, counts: undefined, isKey: true };
}
