import { hasEligibleWriting } from './search-retrieval.ts';
import { resultKey, cachedSearch } from './search-cache.js';
import { CONTENT_MANIFEST_MAX_AGE_MS, readContentCacheGeneration } from '../content-manifest.js';
import { projectionKey } from './search-publish.js';
import { readProjection } from './search-snapshot.js';
import { dev } from '$app/environment';
import {
	preloadSearchVectors,
	semanticMatches,
	scheduleEmbeddingWarmup
} from './search-embeddings.js';
import redirectSource from '../../../_redirects?raw';
import { listAllContent } from '../list-all-content.js';
import { fetchContentFromGithub } from '../content.js';
import {
	cachedSearchIndex,
	publishedSearchIndex,
	projectSearchCatalog,
	searchCatalog,
	parseSearchRedirects,
	resolveSearchRedirect
} from './site-search.js';
const redirects = parseSearchRedirects(redirectSource);
// Only literal local redirects to an existing public article can be aliases.
// Never treat wildcard rules, external URLs or filtered destinations as titles.
/** @type {Map<string,string>} */
const aliases = new Map();
for (const [from] of redirects) {
	if (!/^\/[a-z0-9_/-]+$/i.test(from)) continue;
	const to = resolveSearchRedirect(from, redirects);
	if (/^\/[a-z0-9_-]+$/.test(to)) aliases.set(from.slice(1).replace(/\/$/, '').toLowerCase(), to);
}
/** @param {import('../site-search.js').SearchResult} record */
export function articleAliases(record) {
	if (record.type !== 'article') return;
	const names = [...aliases].filter(([, url]) => url === record.url).map(([name]) => name);
	return names.length ? names : undefined;
}
/** @typedef {ReturnType<typeof cachedSearchIndex>} Catalog */
/** @type {{generation:string, until:number, value:Promise<Catalog>, verified:boolean}|undefined} */
let current;
/** Public server-only catalog, shared by keyword search and the assistant.
 * @param {typeof globalThis.fetch} fetch @param {App.Platform | undefined} platform
 * @param {import('../search-filters.ts').ParsedQuery | Pick<import('../search-filters.ts').ParsedQuery, 'text'|'excluded'>} query
 * @param {string} [generation] @param {boolean} [allowProjection]
 * @returns {Promise<Catalog>} */
export async function loadSearchCatalog(
	fetch,
	platform,
	query,
	generation,
	allowProjection = true
) {
	const store = platform?.env?.CONTENT_MANIFEST;
	// Ask can quote body text. Either key may replicate first, and concurrent
	// publishers can leave different generations behind. Resolve disagreements
	// at the source without writing to KV or using an old in-memory copy.
	if ('filters' in query) {
		let observed = '';
		const [published, marker] = await Promise.all([
			listAllContent(fetch, platform, (key) => {
				observed = key;
			}),
			readContentCacheGeneration(store)
		]);
		if (store && (!marker || !observed)) throw new Error('Search publication is not synchronized');
		let items = published;
		if (store && marker && observed !== marker) {
			// A stale source response must never resurrect a withdrawn or edited
			// passage. Require the public copies to agree, including the marker’s
			// projection when it has reached this location.
			const [live, projection] = await Promise.all([
				fetchContentFromGithub(fetch),
				readProjection(store, projectionKey(marker))
			]);
			const visible =
				projection &&
				new Set(projection.records.filter((r) => r.type === 'article').map((r) => r.slug));
			const confirmed = new Map(live.filter((p) => !p.isPrivate).map((p) => [p.slug, p]));
			items = published.filter((p) => {
				if (p.category === 'talk' || p.category === 'podcast') return true;
				const current = confirmed.get(p.slug);
				return (
					!p.isPrivate &&
					(!visible || visible.has(p.slug)) &&
					current &&
					p.title === current.title &&
					p.content === current.content
				);
			});
		}
		const catalog = cachedSearchIndex(projectSearchCatalog(items, redirects), items);
		if (hasEligibleWriting(catalog, query) && store && platform?.context)
			await catalog.prepare(store, platform.context, !!query.text);
		return catalog;
	}
	if (
		!allowProjection ||
		!generation ||
		current?.generation !== generation ||
		Date.now() >= current.until
	) {
		const expires = Date.parse(generation ?? '') + CONTENT_MANIFEST_MAX_AGE_MS;
		const value = Promise.resolve().then(async () => {
			if (allowProjection && generation && store && expires > Date.now()) {
				const projection = await readProjection(store, projectionKey(generation));
				if (projection) {
					entry.verified = true;
					entry.until = expires;
					return publishedSearchIndex(projection);
				}
			}
			// A missing, expired or partially replicated projection uses the ordinary
			// content loader. Preserve its daily refresh and generation checks.
			const items = await listAllContent(fetch, platform, (observed) => {
				entry.verified = !!generation && observed === generation;
			});
			if (!entry.verified) entry.until = 0;
			return cachedSearchIndex(projectSearchCatalog(items, redirects), items);
		});
		const entry = {
			generation: generation ?? '',
			until: Date.now() + 60_000,
			value,
			verified: false
		};
		current = entry;
		value.catch(() => {
			if (current === entry) current = undefined;
		});
	}
	const catalog = await current.value;
	const needsText = query.text || query.excluded.length;
	if (needsText && store && platform?.context) {
		// Issue the immutable matrix, passage and dictionary reads concurrently.
		if (!dev && query.text) preloadSearchVectors(platform, catalog);
		try {
			await catalog.prepare(store, platform.context, !!query.text);
		} catch (error) {
			if (!catalog.projection || !allowProjection) throw error;
			return loadSearchCatalog(fetch, platform, query, generation, false);
		}
	}
	return catalog;
}
// The marker and manifest can reach a colo in either order. Only expose the
// generation if the exact catalog returned for this request was verified.
/** @param {typeof globalThis.fetch} fetch @param {App.Platform | undefined} platform
 * @param {string} [generation] */
export async function loadSearchTitles(fetch, platform, generation) {
	const catalog = await loadSearchCatalog(fetch, platform, { text: '', excluded: [] }, generation);
	const entry = current;
	if (
		generation &&
		(!entry?.verified || entry.generation !== generation || (await entry.value) !== catalog)
	)
		return;
	return catalog.records;
}
/** @param {typeof globalThis.fetch} fetch @param {App.Platform | undefined} platform
 * @param {ReturnType<import('./site-search.js').parseSearchParams>} params @param {string} [generation] */
export async function loadSiteSearch(fetch, platform, params, generation) {
	const started = performance.now();
	const env = platform?.env;
	const key = resultKey(params, generation, env?.CF_VERSION_METADATA?.id);
	let catalogStart = started;
	let indexed = started;
	let indexMs = 0;
	/** @type {'unused'|'built'|'reused'|'restored'} */
	let indexState = 'unused';
	let source = 'unused';
	const { result, cache } = await cachedSearch(
		env?.CONTENT_MANIFEST,
		key,
		platform?.context,
		params,
		async (page, complete) => {
			// Start only after a result-cache miss. Never send the query or run AI speculatively.
			catalogStart = performance.now();
			const catalog = await loadSearchCatalog(fetch, platform, page.terms, generation);
			const alias = aliases.get(
				page.terms.text.toLowerCase().replace(/^\//, '').replace(/\/$/, '').replaceAll(' ', '-')
			);
			source = catalog.projection ? 'projection' : 'content';
			indexed = performance.now();
			// Let vector I/O run while the first lexical query builds the lazy index.
			const semantic = semanticMatches(catalog, dev ? undefined : platform, page.terms.text);
			if (page.terms.text) {
				const warm = catalog.engineReady;
				const before = performance.now();
				void catalog.engine;
				indexMs = Math.round((performance.now() - before) * 100) / 100;
				indexState = warm ? 'reused' : catalog.restored ? 'restored' : 'built';
			}
			// Public canonical searches rank once. The cache returns just the requested slice.
			const range = complete ? { ...page, limit: catalog.records.length } : page;
			const results = searchCatalog(catalog, range, await semantic, alias);
			if (!dev && page.terms.text) scheduleEmbeddingWarmup(catalog, platform);
			return results;
		},
		() => current?.generation === generation && current?.verified === true
	);
	if (cache === 'hit') catalogStart = indexed = performance.now();
	return {
		...result,
		timing: {
			cache,
			indexState,
			source,
			indexMs,
			lookupMs: Math.round((catalogStart - started) * 100) / 100,
			loadMs: Math.round((indexed - catalogStart) * 100) / 100,
			searchMs: Math.round((performance.now() - indexed) * 100) / 100
		}
	};
}
