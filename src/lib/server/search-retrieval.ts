import { tokenizer } from '@orama/orama/components';
import { mismatches, type ParsedQuery } from '../search-filters.ts';
import { createIdeasSearchSnippet } from '../ideas-search-snippet.js';
import { identifiers, searchWords, specificTerm, SEARCH_STOP_WORDS } from '../search-terms.js';
import { normalizeSearch, type SearchResult } from '../site-search.js';
import type { createSearchIndex } from './site-search.js';
import { constraints, lexicalHits } from './search-matching.ts';

type Catalog = ReturnType<typeof createSearchIndex>;
type Passage = Catalog['passages'][number];
export type AssistantSource = {
	id: number;
	title: string;
	url: string;
	section: string;
	text: string;
};

// Prefer windows covering several distinct query terms over the first incidental match.
// Excerpts already contain plain text. Never splice across the lead/body omission.
export function passagePreview(text: string, question: string) {
	const words = new Set(terms(question.replace(/\b(?:give|one|two|each|essay|specific)\b/gi, ' ')));
	const limit = 240;
	let best = '',
		score = -1;
	for (const piece of text.split('\n…\n')) {
		// Score complete sentence starts as well as windows inside long paragraphs.
		const starts = new Set([0]);
		for (const match of piece.matchAll(/[.!?]\s+|[\p{L}\p{N}]+/gu)) {
			if (/^[.!?]/.test(match[0])) starts.add(match.index + match[0].length);
			else if (match.index > limit && words.has(terms(match[0])[0]))
				starts.add(piece.indexOf(' ', match.index - 55) + 1);
		}
		for (const left of starts) {
			let right = Math.min(left + limit, piece.length);
			const boundary = piece.lastIndexOf(' ', right);
			if (right < piece.length && boundary > left) right = boundary;
			// The prompt's byte cap can cut off a word even inside this window.
			const end = piece.slice(left, right).match(/^([\s\S]{70,}[.!?])(?:\s|$)/u);
			if (end) right = left + end[1].length;
			const excerpt = piece.slice(left, right);
			const tokens = terms(excerpt);
			const hits = new Set(tokens.filter((word) => words.has(word)));
			// Prefer a definition or example and keep the matching words near the front.
			const first = tokens.findIndex((word) => words.has(word));
			const weight =
				first < 0 ? 0 : hits.size * 2 + Number(excerpt.includes(':')) + 1 / (2 + first);
			if (weight > score) {
				const clipped = right < piece.length && !/[.!?]$/.test(excerpt);
				best = (left ? '…' : '') + excerpt.replace(/ +([.,:;!?])/g, '$1') + (clipped ? '…' : '');
				score = weight;
			}
		}
	}
	return best;
}

const maxSources = 4;
const maxPerArticle = 2;
const encoder = new TextEncoder();
function truncate(text: string, maxBytes: number) {
	while (encoder.encode(text).length > maxBytes)
		text = text.slice(0, Math.floor(text.length * 0.9));
	return text;
}

// Stem words for relevance only. Literal filters still use the original text.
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

// Cache only catalog data. A new index supplies new record identities.
const titles = new WeakMap<SearchResult, string[]>();
function titleTerms(record: SearchResult) {
	const cached = titles.get(record);
	if (cached) return cached;
	const words = terms(record.title);
	titles.set(record, words);
	return words;
}

function comparisonParts(text: string) {
	const comparison =
		text.match(
			/^(?:compare|contrast|(?:what(?:'s| is) the )?difference between)\s+(.+?)\s+(?:and|with|versus|vs\.?)\s+([^?!\n]+)/i
		) ?? text.match(/^(.+?)\s+(?:versus|vs\.?)\s+([^?!\n]+)/i);
	// Keep decimal points and dotted names. A later sentence is an instruction,
	// not another release constraint on the final article.
	return comparison
		? [comparison[1], comparison[2].split(/(?<!\b\p{L}\.\p{L})\.(?=\s|$)/u, 1)[0]]
		: [text];
}

// Prefer the longest non-overlapping titles, in reading order. When only one
// title is known, a comparison can still name a second, unnamed subject.
function subjects(catalog: Catalog, text: string) {
	const question = terms(text);
	const mentions = [];
	for (const record of catalog.records) {
		if (record.type !== 'article') continue;
		const title = titleTerms(record);
		const start = phraseStart(question, title);
		if (start >= 0) mentions.push({ record, start, end: start + title.length });
	}
	mentions.sort((a, b) => a.start - b.start || b.end - a.end);
	const first = mentions[0];
	const parts = comparisonParts(text);
	if (!first) return parts.map((text) => ({ text, record: undefined }));
	const second = mentions.find((m) => m.start >= first.end);
	if (second) {
		// A qualifier can sit outside the title, e.g. "the React 18.2 section of Clone Open Source Apps".
		return [first, second].map(({ record }, i) => {
			const part = parts[i];
			const qualified =
				parts.length === 2 &&
				identifiers(normalizeSearch(part)).length > 0 &&
				phraseStart(terms(part), titleTerms(record)) >= 0;
			return { text: qualified ? part : record.title, record };
		});
	}
	return parts.map((part) => ({
		text: part,
		record: phraseStart(terms(part), titleTerms(first.record)) >= 0 ? first.record : undefined
	}));
}

// Keep a release tied to its product without requiring every word in a question.
// "Python 3.0" and "6.3 Astra" both need more than a coincidental version hit.
const versionContext = new Set([
	...SEARCH_STOP_WORDS,
	'version',
	'release',
	'compare',
	'contrast',
	'between',
	'changed',
	'changes',
	'new',
	'explain',
	'summarize',
	'about',
	'support',
	'versus',
	'vs'
]);
function subjectRequirements(catalog: Catalog, text: string) {
	const words = searchWords(normalizeSearch(text));
	const required = words.filter(specificTerm);
	for (const [i, word] of words.entries()) {
		if (!/^\d+\./.test(word)) continue;
		const before = words[i - 1];
		const choices = [
			before === 'version' || before === 'release' ? words[i - 2] : before,
			words[i + 1]
		].filter((term) => term && !versionContext.has(term) && !/^\d/.test(term));
		// Resolve ambiguous neighbors ("Summarize 3.0 Software") using published
		// titles. Otherwise retain the conventional product-first reading,
		// even if that product is missing from the catalog ("Ruby 3.0 add").
		const product =
			choices.length < 2
				? choices[0]
				: (choices.find((term) =>
						catalog.records.some((record) => {
							if (record.type !== 'article') return false;
							const title = searchWords(normalizeSearch(record.title));
							return title.some(
								(t, j) => t === word && (title[j - 1] === term || title[j + 1] === term)
							);
						})
					) ?? choices[0]);
		if (product && !required.includes(product)) required.push(product);
	}
	return required;
}

const referenceHeading =
	/^(related links|related reads|references|further references|resources|links)$/i;
type SemanticLookup = () => Promise<{ id: string; score: number }[] | null>;
type Retrieval = {
	initial: AssistantSource[];
	provisional?: boolean;
	refine?: () => Promise<AssistantSource[]>;
};

// Orama falls back to any matching term. A single incidental word in a long
// question shouldn't outrank a close paraphrase. Keep exact headings pinned.
function strongMatch(passage: Passage, text: string) {
	const words = headingWords(text);
	const question = new Set(words);
	const match = new Set(
		headingWords([passage.record.title, passage.heading, passage.text].join(' '))
	);
	return (
		phraseStart(words, headingWords(passage.heading)) >= 0 ||
		[...question].filter((word) => match.has(word)).length * 2 >= question.size
	);
}

export function prepareAssistantSources(
	catalog: Catalog,
	query: ParsedQuery,
	semantic?: SemanticLookup
): Retrieval {
	// Impossible year, topic or content filters need no Markdown or BM25 work.
	if (!hasEligibleWriting(catalog, query)) return { initial: [] };
	const allowed = constraints(catalog, query);
	// Compare each release independently. A source about the second release
	// need not mention the first one or repeat the wording of the question.
	const eligibleFor = (text: string) => {
		const required = subjectRequirements(catalog, text);
		return (p: Passage) =>
			p.record.type === 'article' &&
			!p.metadata &&
			p.text.length >= 40 &&
			allowed.document(p.record) &&
			allowed.passage(p, required) &&
			!mismatches(p.record, query.filters).length;
	};
	const groups = subjects(catalog, query.text);
	const lists = groups.map(({ text, record }) => {
		const eligible = eligibleFor(text);
		// Only constrain a comparison side to its named article. A standalone
		// question can have a better section match than a generic title.
		const required = groups.length > 1 ? record : undefined;
		const hits = lexicalHits(catalog, text, true)
			.map((hit) => catalog.passages[Number(hit.id)])
			.filter((p) => (!required || p.record === required) && eligible(p));
		const words = headingWords(text);
		const candidates = new Set(hits.map((p) => p.record));
		for (const candidate of [...candidates].slice(0, maxSources)) {
			const heading = catalog.byRecord
				.get(candidate)
				?.find((p) => p.heading && phraseStart(words, headingWords(p.heading)) >= 0 && eligible(p));
			if (heading) return [heading, ...hits];
		}
		if (!record || hits[0]?.record === record) return hits;
		// A stemmed title can match even if the literal search missed its body.
		const named = candidates.has(record)
			? hits.filter((p) => p.record === record)
			: (catalog.byRecord.get(record) ?? []).filter(eligible);
		return [...named, ...hits];
	});

	// Interleave the two rankings so one article can't consume both initial slots.
	const ranked = new Set<Passage>();
	for (let i = 0; lists.some((list) => i < list.length); i++) {
		for (const list of lists) if (list[i]) ranked.add(list[i]);
	}
	const substantive = [...ranked].filter((p) => !referenceHeading.test(p.heading));
	const passages = substantive.length ? substantive : [...ranked];
	const select = (ranked: Iterable<Passage>) => selectSources(catalog, query, allowed, ranked);
	// Explicit titles, comparisons, literals and empty searches need no embedding.
	if (
		!semantic ||
		!passages.length ||
		groups.length !== 1 ||
		groups[0].record ||
		query.phrases.length
	)
		return { initial: select(passages) };

	const eligible = eligibleFor(groups[0].text);
	const first = passages[0];
	const pinned = strongMatch(first, query.text);
	return {
		initial: select([first]),
		provisional: !pinned,
		async refine() {
			const related = await semantic().catch(() => null);
			const extras = new Set<Passage>();
			for (const { id, score } of related ?? []) {
				const p = catalog.passages[Number(id)];
				if (!p || score < 0.65 || !eligible(p) || referenceHeading.test(p.heading)) continue;
				if (pinned && p === first) continue;
				extras.add(p);
				if (extras.size === 2) break;
			}
			// Only a pinned first source has already been given a citation number.
			return select(new Set([...(pinned ? [first] : []), ...extras, ...passages]));
		}
	};
}

export async function retrieveAssistantSources(
	catalog: Catalog,
	query: ParsedQuery,
	semantic?: SemanticLookup
) {
	const plan = prepareAssistantSources(catalog, query, semantic);
	return plan.refine ? plan.refine() : plan.initial;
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

export function hasEligibleWriting(catalog: Catalog, query: ParsedQuery) {
	return catalog.records.some((r) => r.type === 'article' && !mismatches(r, query.filters).length);
}
function selectSources(
	catalog: Catalog,
	query: ParsedQuery,
	allowed: ReturnType<typeof constraints>,
	passages: Iterable<Passage>
) {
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
