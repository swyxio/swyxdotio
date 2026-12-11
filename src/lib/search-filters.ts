import { normalizeSearch, SEARCH_TYPES } from './site-search.js';

export const filterKeys = ['type', 'year', 'tag', 'source'] as const;
export type FilterKey = (typeof filterKeys)[number];
export type Filters = Record<FilterKey, string>;
export type Vocabulary = { years: string[]; tags: string[]; sources: string[] };
type Token = { key: FilterKey; value: string; start: number; end: number; error: string };

function options(key: FilterKey, vocabulary?: Vocabulary) {
	if (key === 'type') return SEARCH_TYPES.slice(1).map(([value]) => value);
	return vocabulary?.[`${key}s`];
}

export function formatFilter(key: FilterKey, value: string) {
	return key + ':' + (/\s|"/.test(value) ? JSON.stringify(value) : value);
}

export function formatQuery(data: Filters & { q: string }) {
	return [
		data.q,
		...filterKeys
			.filter((key) => data[key] && !(key === 'type' && data[key] === 'all'))
			.map((key) => formatFilter(key, data[key]))
	]
		.filter(Boolean)
		.join(' ');
}

export function parseQuery(raw: string, vocabulary?: Vocabulary) {
	const filters: Filters = { type: 'all', year: '', tag: '', source: '' };
	const tokens: Token[] = [];
	// Only standalone, recognized keys are special. Keep URLs and other punctuation literal.
	const pattern = /(?<!\S)(type|year|tag|source):("(?:\\.|[^"\\])*"?|[^\s"]*)/gi;
	let text = '';
	let last = 0;
	for (const match of raw.matchAll(pattern)) {
		const key = match[1].toLowerCase() as FilterKey;
		const start = match.index;
		const end = start + match[0].length;
		let value = match[2];
		let error = '';
		if (value.startsWith('"')) {
			try {
				value = JSON.parse(value);
			} catch {
				error = `Close the quotes around the ${key} value.`;
			}
		}
		value = key === 'tag' ? normalizeSearch(value) : value.toLowerCase();
		const choices = options(key, vocabulary);
		if (tokens.some((t) => t.key === key)) error = `Use only one ${key} filter.`;
		else if (!error && !value) error = `Choose a ${key} value.`;
		else if (!error && key === 'year' && !/^\d{4}$/.test(value)) error = 'Enter a four-digit year.';
		else if (
			!error &&
			((key === 'tag' && value.length > 80) || (key === 'source' && value.length > 100))
		)
			error = `The ${key} value is too long.`;
		else if (!error && choices?.length && !choices.includes(value))
			error = `Unknown ${key} “${value}”.`;
		if (!error) filters[key] = value;
		tokens.push({ key, value, start, end, error });
		text += raw.slice(last, start);
		last = end;
	}
	const q = (text + raw.slice(last)).trim().replace(/\s+/g, ' ');
	const error =
		tokens.find((token) => token.error)?.error ||
		(q.length > 120 ? 'Use up to 120 characters of search text.' : '');
	const params = new URLSearchParams({ q });
	for (const key of filterKeys)
		if (filters[key] && !(key === 'type' && filters[key] === 'all')) params.set(key, filters[key]);
	return { raw, q, filters, tokens, error, params };
}

export type ParsedQuery = ReturnType<typeof parseQuery>;

export function setFilter(query: ParsedQuery, key: FilterKey, value: string) {
	const next = !value || (key === 'type' && value === 'all') ? '' : formatFilter(key, value);
	const token = query.tokens.find((t) => t.key === key);
	if (!token) return [query.raw.trimEnd(), next].filter(Boolean).join(' ');
	return (query.raw.slice(0, token.start) + next + query.raw.slice(token.end)).trim();
}

export function completions(query: ParsedQuery, caret: number, vocabulary?: Vocabulary) {
	const { raw, tokens } = query;
	const token = tokens.find((t) => caret > t.start && caret <= t.end);
	if (token) {
		const { key, start, end } = token;
		const prefix = normalizeSearch(raw.slice(start + key.length + 1, caret).replace(/^"|"$/g, ''));
		const values = options(key, vocabulary) || [];
		if (caret <= start + key.length || (values.includes(token.value) && caret === end)) return;
		const items = values
			.filter((v) => v.startsWith(prefix))
			.slice(0, 8)
			.map((v) => formatFilter(key, v));
		if (items.length) return { start, end, items, isKey: false };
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
	if (items.length) return { start: caret - prefix.length, end: caret, items, isKey: true };
}
