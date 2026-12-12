import { tokenizer } from '@orama/orama/components';
import type { ParsedQuery } from '../search-filters.ts';
import { createIdeasSearchSnippet } from '../ideas-search-snippet.js';
import { SEARCH_STOP_WORDS } from '../search-terms.js';
import { normalizeSearch, type SearchResult } from '../site-search.js';
import type { createSearchIndex } from './site-search.js';
import { constraints, lexicalHits, mismatches } from './search-matching.ts';

type Catalog = ReturnType<typeof createSearchIndex>;
type Passage = Catalog['passages'][number];
export type AssistantSource = {
	id: number;
	title: string;
	url: string;
	section: string;
	text: string;
};

const maxSources = 4;
const maxPerArticle = 2;
const encoder = new TextEncoder();
function truncate(text: string, maxBytes: number) {
	while (encoder.encode(text).length > maxBytes)
		text = text.slice(0, Math.floor(text.length * 0.9));
	return text;
}

// Stemming is only for recognizing titles and headings. Literal filters still use the original text.
const english = tokenizer.createTokenizer({
	stemming: true,
	stopWords: [...SEARCH_STOP_WORDS],
	allowDuplicates: true
});
function terms(text: string) {
	// Don't retain arbitrary user queries in the tokenizer's normalization cache.
	return english.tokenize(normalizeSearch(text), undefined, undefined, false);
}

function headingWords(text: string) {
	return terms(text.replace(/\b(?:choose|choosing|select|selecting)\b/gi, 'pick'));
}

function phraseStart(question: string[], phrase: string[]) {
	if (phrase.length < 2 || phrase.length > question.length) return -1;
	return question.findIndex((_, i) => phrase.every((word, j) => question[i + j] === word));
}

function mentionedArticles(records: SearchResult[], question: string[]) {
	const matches = [];
	for (const record of records) {
		if (record.type !== 'article') continue;
		const title = terms(record.title);
		const start = phraseStart(question, title);
		if (start >= 0) matches.push({ record, start, end: start + title.length });
	}
	// Prefer the longest title at a position. A shorter title inside it isn't a second subject.
	matches.sort((a, b) => a.start - b.start || b.end - a.end);
	const first = matches[0];
	return first
		? [first, matches.find((m) => m.start >= first.end)]
				.filter((m) => m !== undefined)
				.map((m) => m.record)
		: [];
}

function comparisonParts(text: string) {
	const comparison =
		text.match(
			/^(?:compare|contrast|(?:what(?:'s| is) the )?difference between)\s+(.+?)\s+(?:and|with|versus|vs\.?)\s+([^?!.]+)/i
		) ?? text.match(/^(.+?)\s+(?:versus|vs\.?)\s+([^?!.]+)/i);
	return comparison ? comparison.slice(1, 3) : [text];
}

// Check only the strongest candidate articles. A full body match can hide a
// better heading in the same article, and a generic title may describe the question.
function matchingSection(
	catalog: Catalog,
	hits: Passage[],
	text: string,
	allowed: ReturnType<typeof constraints>
) {
	const words = headingWords(text);
	const checked = new Set<SearchResult>();
	for (const { record } of hits) {
		if (checked.has(record)) continue;
		checked.add(record);
		const section = catalog.byRecord
			.get(record)
			?.find(
				(p) =>
					p.heading &&
					p.text.length >= 40 &&
					phraseStart(words, headingWords(p.heading)) >= 0 &&
					allowed.passage(p)
			);
		if (section) return section;
		if (checked.size === maxSources) break;
	}
}

function subjects(catalog: Catalog, text: string) {
	const titles = mentionedArticles(catalog.records, terms(text));
	if (titles.length === 2) return titles.map((record) => ({ text: record.title, record }));
	const parts = comparisonParts(text);
	return parts.map((part) => ({
		text: part,
		record: titles.find((t) => phraseStart(terms(part), terms(t.title)) >= 0)
	}));
}

const referenceHeading = /^(related links|references|further references|resources|links)$/i;
function rankedPassages(catalog: Catalog, query: ParsedQuery) {
	const allowed = constraints(catalog, query);
	const eligible = (p: Passage) =>
		p.record.type === 'article' &&
		!p.metadata &&
		p.text.length >= 40 &&
		allowed.document(p.record) &&
		allowed.passage(p) &&
		!mismatches(p.record, query.filters).length;
	const groups = subjects(catalog, query.text);
	const lists = groups.map(({ text, record }) => {
		const found = lexicalHits(catalog, text, true)
			.map((hit) => catalog.passages[Number(hit.id)])
			.filter((p) => eligible(p) && (groups.length === 1 || !record || p.record === record));
		const heading = matchingSection(catalog, found, text, allowed);
		if (heading) return [heading, ...found];
		if (!record || found[0]?.record === record) return found;
		// Stemming can recognize a named essay even when the literal body search missed it.
		const matches = found.filter((p) => p.record === record);
		const preferred = matches.length
			? matches
			: (catalog.byRecord.get(record) ?? []).filter(eligible);
		return [...preferred, ...found];
	});
	// Give each side one slot before taking a second passage from either.
	const ranked = new Set<Passage>();
	const longest = Math.max(...lists.map((list) => list.length));
	for (let i = 0; i < longest; i++) {
		for (const list of lists) if (list[i]) ranked.add(list[i]);
	}
	const substantive = [...ranked].filter((p) => !referenceHeading.test(p.heading));
	return { passages: substantive.length ? substantive : ranked, allowed };
}

// Reserve room for the matching words even when the section lead is long.
function excerpt(passage: Passage, lead: Passage | undefined, query: ParsedQuery, budget: number) {
	const prefix =
		lead && lead !== passage ? truncate(lead.text, Math.floor(budget * 0.65)) + '\n…\n' : '';
	const available = budget - encoder.encode(prefix).length;
	const text = passage.text;
	if (encoder.encode(text).length <= available) return prefix + text;
	const snippet = createIdeasSearchSnippet(text, query.phrases[0] || query.text, available);
	const match = snippet.find((part) => part.matched);
	const start = truncate(text, available);
	if (!match || start.includes(match.text)) return prefix + start;
	return prefix + truncate(snippet.map((part) => part.text).join(''), available);
}

export function retrieveAssistantSources(catalog: Catalog, query: ParsedQuery) {
	const { passages, allowed } = rankedPassages(catalog, query);
	const sources: AssistantSource[] = [];
	const documents = new Map<string, number>();
	let remaining = 4000;
	for (const passage of passages) {
		if (sources.length >= maxSources || remaining < 100) break;
		const { record, anchor } = passage;
		const count = documents.get(record.id) || 0;
		if (count >= maxPerArticle) continue;
		documents.set(record.id, count + 1);
		const lead = catalog.byRecord
			.get(record)
			?.find((p) => p.anchor === anchor && !p.metadata && allowed.passage(p));
		const text = excerpt(passage, lead, query, Math.min(1200, remaining));
		remaining -= encoder.encode(text).length;
		sources.push({
			id: sources.length + 1,
			title: truncate(record.title, 160),
			url:
				anchor && record.url.startsWith('/') ? record.url.split('#')[0] + '#' + anchor : record.url,
			section: truncate(passage.heading, 160),
			text
		});
	}
	return sources;
}
