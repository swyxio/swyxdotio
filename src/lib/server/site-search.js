import { searchWords, identifiers, searchTerms, releaseRank } from '../search-terms.js';
import { readQuery } from '../search-filters.ts';
import { lexicalHits, constraints, applyFilters } from './search-matching.ts';
import { create, insert } from '@orama/orama';
import { passageIndex, savePostings, restorePostings } from './search-index.ts';
import { publicContentUrl } from '../sitemap.js';
import { COMMON_DESTINATIONS, exactDestination, normalizeSearch } from '../site-search.js';
import { extractContentDescription } from '../content-description.js';
import {
	checksum,
	readPublishedBodies,
	compileBodies,
	loadBodies,
	bodyKey,
	lexicalKey,
	readArtifact,
	writeArtifact
} from './search-snapshot.js';
import { createIdeasSearchSnippet } from '../ideas-search-snippet.js';
/** @typedef {import('../site-search.js').SearchResult} SearchResult */
/** @param {Record<string,any>[]} items */
export function projectSearchCatalog(items, redirects = /** @type {[string,string][]} */ ([])) {
	const records = COMMON_DESTINATIONS.map((r) => ({
		...r,
		source: 'swyx.io',
		category: 'page',
		slug: '',
		date: ''
	}));
	const seen = new Set(records.map((r) => r.url));
	for (const item of items) {
		if (item.isPrivate || !item.title) continue;
		const type =
			item.category === 'talk' ? 'talk' : item.category === 'podcast' ? 'podcast' : 'article';
		let url =
			type === 'podcast'
				? item.url
				: type === 'talk'
					? item.instances?.[0]?.video
					: item.canonical || (item.slug ? `/${item.slug}` : null);
		if (type === 'article' && item.canonical) {
			const localCanonical = publicContentUrl(/** @type {import('../types').ContentItem} */ (item));
			if (localCanonical) url = new URL(localCanonical).pathname;
		}
		// A talk without a recording may share a published article slug; otherwise it has no full page.
		if (
			type === 'talk' &&
			!url &&
			item.slug &&
			items.some(
				(x) =>
					x.slug === item.slug && x.category !== 'talk' && x.category !== 'podcast' && !x.isPrivate
			)
		)
			url = `/${item.slug}`;
		if (url) {
			try {
				const destination = new URL(url, 'https://swyx.io');
				if (!['http:', 'https:'].includes(destination.protocol)) continue;
				if (['swyx.io', 'www.swyx.io'].includes(destination.hostname))
					url = destination.pathname + destination.search + destination.hash;
			} catch {
				continue;
			}
		}

		if (url?.startsWith('/')) url = resolveSearchRedirect(url, redirects);
		if (!url || !/^(\/[^/]|\/$|https?:\/\/)/.test(url) || seen.has(url)) continue;
		seen.add(url);
		const date = new Date(item.date);
		const year =
			Number.isNaN(+date) || date.getUTCFullYear() < 1900 ? '' : String(date.getUTCFullYear());
		records.push({
			id: `${type}:${url}`,
			title: String(item.title),
			url,
			type,
			snippet: extractContentDescription(
				'',
				item.description ||
					item.desc ||
					item.decscription ||
					item.subtitle ||
					item.venues ||
					item.instances
						?.map((/** @type {any} */ x) => x.venue)
						.filter(Boolean)
						.join(' · ') ||
					''
			),
			year,
			slug: item.slug || '',
			category: String(item.category || 'note').toLowerCase(),
			date: Number.isNaN(+date) ? '' : date.toISOString(),
			source: new URL(url, 'https://swyx.io').hostname.replace(/^www\./, ''),
			tags: [
				...new Set(
					[
						...(Array.isArray(item.tags) ? item.tags : []),
						...(Array.isArray(item.categories) ? item.categories : [])
					]
						.map((tag) => normalizeSearch(String(tag)))
						.filter(Boolean)
				)
			]
		});
	}
	return records;
}
/** @typedef {{id:string,record:SearchResult,text:string,heading:string,anchor:string,searchable:string,metadata:boolean}} Passage */
/** @param {SearchResult[]} records @param {ReturnType<typeof compileBodies>} articles */
function buildPassages(records, articles) {
	/** @type {Passage[]} */
	const passages = [];
	/** @type {Map<SearchResult, typeof passages>} */
	const byRecord = new Map();
	for (const record of records) {
		const start = passages.length;
		const body = record.type === 'article' ? (articles.get(record.slug ?? '') ?? []) : [];
		for (const [index, passage] of [
			{ text: record.snippet, heading: '', anchor: '' },
			...body
		].entries()) {
			const id = String(passages.length);
			/** @type {string|undefined} */
			let normalized;
			passages.push({
				id,
				record,
				text: passage.text,
				heading: passage.heading,
				anchor: passage.anchor,
				metadata: index === 0,
				get searchable() {
					return (normalized ??= normalizeSearch(
						[record.title, ...record.tags, passage.heading, passage.text].join('\n')
					));
				}
			});
		}
		byRecord.set(record, passages.slice(start));
	}
	return { passages, byRecord };
}

/** @param {Passage[]} passages */
function buildEngine(passages) {
	const engine = create({
		sort: { enabled: false },
		schema: {
			title: 'string',
			heading: 'string',
			body: 'string',
			topics: 'string',
			path: 'string'
		},
		components: {
			index: passageIndex(),
			tokenizer: {
				language: 'english',
				// Match Orama's default deduplication while preserving Unicode words.
				tokenize: (text) => [...new Set(searchWords(normalizeSearch(text)))]
			}
		}
	});

	for (const { id, record, heading, text } of passages)
		insert(engine, {
			id,
			title: record.title,
			heading,
			body: text,
			topics: record.tags.join(' '),
			path: record.url
		});
	return engine;
}

/** @type {{catalog:ReturnType<typeof createSearchIndex>, metadata:string, content:Map<string,string>}|undefined} */
let index;
/** @param {SearchResult[]} records @param {Record<string,any>[]} [items] */
function publicArticles(records, items = []) {
	const published = new Set(records.filter((r) => r.type === 'article').map((r) => r.slug));
	/** @type {Map<string,string>} */
	const articles = new Map();
	for (const item of items) {
		if (
			item.content &&
			published.has(item.slug) &&
			!item.isPrivate &&
			item.category !== 'talk' &&
			item.category !== 'podcast' &&
			!articles.has(item.slug)
		)
			articles.set(item.slug, item.content);
	}
	return articles;
}
/** @param {SearchResult[]} records @param {Record<string,any>[]} [items] */
export function createSearchIndex(records, items = []) {
	return lazyIndex(records, publicArticles(records, items));
}
/** @param {import('./search-snapshot.js').Projection} projection */
export function publishedSearchIndex(projection) {
	return lazyIndex(projection.records, new Map(), projection);
}
/** @param {SearchResult[]} records @param {Map<string,string>} articles @param {import('./search-snapshot.js').Projection} [projection] */
function lazyIndex(records, articles, projection) {
	/** @type {ReturnType<typeof buildPassages> | undefined} */
	let body;
	/** @type {ReturnType<typeof buildEngine> | undefined} */
	let engine;
	/** @type {Promise<void>|undefined} */
	let loading;
	/** @type {Promise<void>|undefined} */
	let fetching;
	/** @type {string|undefined} */
	let snapshot;
	let restored = false;
	/** @type {string|undefined} */
	let fingerprint = projection?.body;
	const bodiesKey = () => (fingerprint ??= bodyKey(articles));
	function getEngine() {
		if (engine) return engine;
		const { passages } = getBody();
		if (snapshot) {
			try {
				const candidate = buildEngine([]);
				restorePostings(candidate, snapshot, passages.length);
				restored = true;
				return (engine = candidate);
			} catch {
				// Never use a partially restored index.
			} finally {
				snapshot = undefined;
			}
		}
		return (engine = buildEngine(passages));
	}
	/** @param {ReturnType<typeof compileBodies>} [prebuilt] */
	function getBody(prebuilt) {
		if (!body) {
			if (projection && !prebuilt) throw new Error('Search passages not prepared');
			body = buildPassages(records, prebuilt ?? compileBodies(articles));
		}
		return body;
	}
	return {
		records,
		projection,
		/** @param {Parameters<typeof loadBodies>[1]} store @param {Parameters<typeof loadBodies>[2]} [context]
		 * @param {boolean} [lexical] */
		async prepare(store, context, lexical = false) {
			if (body && (!lexical || engine || fetching)) return lexical ? fetching : undefined;
			const key = bodiesKey();
			loading ??= (
				projection
					? readPublishedBodies(store, projection)
					: loadBodies(articles, store, context, key)
			).then((rows) => {
				const { passages } = getBody(rows);
				if (projection && passages.length !== projection.passages) {
					body = undefined;
					throw new Error('Invalid search passage count');
				}
			});
			if (lexical && !engine) {
				// Independent KV reads. Never serialize the index fetch behind passage I/O.
				fetching ??= readArtifact(store, projection?.key ?? lexicalKey(key, records)).then(
					(data) => {
						if (!engine) snapshot = data;
					}
				);
			}
			await Promise.all([loading, lexical && fetching]);
		},
		/** @param {Parameters<typeof loadBodies>[1]} store */
		async publish(store) {
			// Reissue both artifacts together so a frequently republished manifest
			// cannot outlive the passage data that it references.
			const rows = compileBodies(articles);
			getBody(rows);
			const bodyKey = bodiesKey();
			const raw = JSON.stringify({ key: bodyKey, entries: [...rows] });
			const key = lexicalKey(bodyKey, records);
			const data = JSON.stringify(savePostings(getEngine().data.index));
			await Promise.all([
				store.put(bodyKey, raw, { expirationTtl: 7 * 86400 }),
				writeArtifact(store, key, data)
			]);
			return {
				key,
				body: bodyKey,
				digest: checksum(bodyKey, raw),
				passages: getBody().passages.length,
				bytes: new TextEncoder().encode(data).length
			};
		},
		get passages() {
			return getBody().passages;
		},
		get byRecord() {
			return getBody().byRecord;
		},
		get restored() {
			return restored;
		},
		get engineReady() {
			return !!engine;
		},
		get engine() {
			return getEngine();
		}
	};
}
/** @param {SearchResult[]} records @param {Record<string,any>[]} [items] */
export function cachedSearchIndex(records, items = []) {
	// Compare public bodies directly instead of serializing megabytes of Markdown on every request.
	const metadata = JSON.stringify(records);
	const content = publicArticles(records, items);
	if (
		index &&
		metadata === index.metadata &&
		index.content.size === content.size &&
		[...content].every(([slug, text]) => index?.content.get(slug) === text)
	)
		return index.catalog;
	index = { catalog: lazyIndex(records, content), metadata, content };
	return index.catalog;
}
/** @param {URLSearchParams} params */
export function parseSearchParams(params) {
	const query = readQuery(params);
	const categories = (params.get('categories') || '').toLowerCase().split(',').filter(Boolean);
	const scope = params.get('scope') || 'all';
	if (
		categories.length > 8 ||
		categories.some((c) => !/^[a-z]+$/.test(c)) ||
		!['all', 'content'].includes(scope)
	)
		throw new Error('Invalid search filters');
	const sort = params.get('sort') ?? 'relevance';
	if (params.getAll('sort').length > 1 || !['relevance', 'newest', 'oldest'].includes(sort))
		throw new Error('Invalid search sort');
	const page = Number(params.get('page') || 1);
	const limit = Number(params.get('limit') || 20);
	if (
		!Number.isInteger(page) ||
		page < 1 ||
		page > 1000 ||
		!Number.isInteger(limit) ||
		limit < 1 ||
		limit > 100
	)
		throw new Error('Invalid search pagination');
	return { ...query, categories, scope, sort, page, limit };
}
/** @param {ReturnType<typeof createSearchIndex>} catalog @param {ReturnType<typeof parseSearchParams>} params */
export function searchCatalog(
	catalog,
	params,
	semantic = /** @type {{id:string,score:number}[]|null} */ (null),
	alias = ''
) {
	const { source, categories, scope, page, limit } = params;
	const { terms: query, ...publicParams } = params;
	const { text } = query;
	const needle = normalizeSearch(text);
	// Require both the release and its product in hybrid lookups.
	const release = identifiers(needle).length ? searchWords(searchTerms(needle).join(' ')) : [];
	const allowed = constraints(catalog, query);
	/** @param {SearchResult} r */
	const selected = (r) =>
		allowed.document(r) &&
		(!categories.length || categories.includes(r.category || '')) &&
		(scope !== 'content' || r.type !== 'page');
	/** @type {Map<string,{passage:typeof catalog.passages[number], score:number}>} */
	const ranked = new Map();
	if (needle) {
		const found = lexicalHits(catalog, text);
		// Reciprocal rank fusion makes BM25 and cosine ranks comparable. Count each
		// article once per retrieval list so long articles cannot overwhelm the ranking.

		/** @param {{id:string,score:number}[]} hits */
		const uniqueDocuments = (hits) => {
			const seen = new Set();
			return hits.filter((hit) => {
				const passage = catalog.passages[Number(hit.id)];
				if (!allowed.passage(passage, release)) return false;
				const id = passage.record.id;
				if (seen.has(id)) return false;
				seen.add(id);
				return true;
			});
		};
		const lexical = uniqueDocuments(found);
		const semanticUnique = uniqueDocuments(semantic || []);

		const fused = new Map();
		lexical.forEach((h, i) =>
			fused.set(catalog.passages[Number(h.id)].record.id, 1 / (60 + i + 1))
		);
		semanticUnique.forEach((h, i) => {
			const id = catalog.passages[Number(h.id)].record.id;
			fused.set(id, (fused.get(id) || 0) + 1 / (60 + i + 1));
		});
		const hits = semantic ? [...semanticUnique, ...lexical] : lexical;
		for (const hit of hits) {
			const passage = catalog.passages[Number(hit.id)],
				record = passage.record;
			if (!selected(record) || ranked.has(record.id)) continue;
			ranked.set(record.id, { passage, score: semantic ? fused.get(record.id) || 0 : hit.score });
		}
	}
	// Add the exact destination without rewriting the original query. Subject it
	// to the same document constraints, facet counts and sort as every other hit.
	const destination =
		alias && !query.phrases.length && !query.excluded.length
			? catalog.records.find((r) => r.type === 'article' && r.url === alias && selected(r))
			: undefined;
	if (destination && !ranked.has(destination.id)) {
		const passage = catalog.byRecord.get(destination)?.[0];
		if (passage) ranked.set(destination.id, { passage, score: 0 });
	}
	const years = [...new Set(catalog.records.map((r) => r.year).filter(Boolean))].sort().reverse();
	const { results: matches, counts } = applyFilters(
		needle
			? [...ranked.values()].map((hit) => hit.passage.record)
			: catalog.records.filter(selected),
		params,
		years
	);

	/** @param {SearchResult} r */
	const rank = (r) => {
		if (r === destination || exactDestination(r, needle)) return r.url.startsWith('/') ? -1 : 0;
		const title = normalizeSearch(r.title);
		if (release.length) return 1 + releaseRank(r.url, title, release);
		if (title.startsWith(needle)) return 1;
		// A body-only phrase beats isolated words scattered through a document.
		if (needle.includes(' ') && ranked.get(r.id)?.passage.searchable.includes(needle)) return 2;
		return 3;
	};
	if (params.sort === 'newest' || params.sort === 'oldest') {
		const order = params.sort === 'newest' ? -1 : 1;
		matches.sort((a, b) => {
			if (!a.year || !b.year) return Number(!a.year) - Number(!b.year) || a.id.localeCompare(b.id);
			return order * (a.date || a.year).localeCompare(b.date || b.year) || a.id.localeCompare(b.id);
		});
	} else if (needle)
		matches.sort(
			(a, b) =>
				rank(a) - rank(b) ||
				(ranked.get(b.id)?.score || 0) - (ranked.get(a.id)?.score || 0) ||
				String(b.date || '').localeCompare(String(a.date || ''))
		);
	// Counts describe this query with all the other active filters applied.
	const domains = [
		...new Set(catalog.records.map((r) => r.source).filter((s) => typeof s === 'string'))
	];
	const sourceCounts = Object.fromEntries(domains.map((s) => [s, counts.source[s] || 0]));
	const sources = domains
		.filter((s) => sourceCounts[s] || s === source)
		.sort((a, b) => sourceCounts[b] - sourceCounts[a] || a.localeCompare(b));

	return {
		results: matches.slice((page - 1) * limit, page * limit).map((record) => {
			const hit = ranked.get(record.id);
			if (!hit) return record;
			const { passage, score } = hit;
			const snippetParts = createIdeasSearchSnippet(passage.text, text);
			const url =
				passage.anchor &&
				record.url.startsWith('/') &&
				record !== destination &&
				!exactDestination(record, needle) &&
				(!release.length || rank(record) > 2)
					? record.url.split('#')[0] + '#' + passage.anchor
					: record.url;
			return {
				...record,
				url,
				snippet: snippetParts.map((p) => p.text).join(''),
				snippetParts,
				section: url === record.url ? undefined : passage.heading,
				score
			};
		}),
		total: matches.length,
		years,
		counts,
		tags: [...new Set(catalog.records.flatMap((r) => r.tags))].sort(),
		sources,
		sourceCounts,
		mode: semantic ? 'hybrid' : 'bm25',
		...publicParams
	};
}

/** @param {string} source @returns {[string,string][]} */
export function parseSearchRedirects(source) {
	return source
		.split(/\r?\n/)
		.filter((line) => line.trim() && !line.trim().startsWith('#'))
		.map((line) => line.trim().split(/\s+/))
		.filter((parts) => parts.length >= 3 && /^30[1278]$/.test(parts[2]))
		.map((parts) => [parts[0], parts[1]]);
}
/** @param {string} url @param {[string,string][]} rules */
export function resolveSearchRedirect(url, rules) {
	const seen = new Set();
	for (let hop = 0; hop < 5 && !seen.has(url); hop++) {
		seen.add(url);
		const path = new URL(url, 'https://swyx.io').pathname;
		const rule = rules.find(([source]) =>
			source.endsWith('*') ? path.startsWith(source.slice(0, -1)) : path === source
		);
		if (!rule) break;
		const [source, destination] = rule;
		url = destination.replaceAll(
			':splat',
			source.endsWith('*') ? path.slice(source.length - 1) : ''
		);
		if (!url.startsWith('/')) break;
	}
	return url;
}
