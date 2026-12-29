import { hasEligibleWriting } from './search-retrieval.ts';
import { resultKey, cachedSearch } from './search-cache.js';
import { dev } from '$app/environment';
import {
	preloadSearchVectors,
	semanticMatches,
	scheduleEmbeddingWarmup
} from './search-embeddings.js';
import redirectSource from '../../../_redirects?raw';
import { listAllContent } from '../list-all-content.js';
import {
	cachedSearchIndex,
	projectSearchCatalog,
	searchCatalog,
	parseSearchRedirects
} from './site-search.js';
const redirects = parseSearchRedirects(redirectSource);
/** @typedef {ReturnType<typeof cachedSearchIndex>} Catalog */
/** @type {{generation:string, until:number, value:Promise<Catalog>, verified:boolean}|undefined} */
let current;
/** Public server-only catalog, shared by keyword search and the assistant.
 * @param {typeof globalThis.fetch} fetch @param {App.Platform | undefined} platform
 * @param {import('../search-filters.ts').ParsedQuery | Pick<import('../search-filters.ts').ParsedQuery, 'text'|'excluded'>} query
 * @param {string} [generation] */
export async function loadSearchCatalog(fetch, platform, query, generation) {
	// The hook has already read the publication generation. Skip the 4 MB
	// manifest and catalog projection while it still names the same content.
	if (!generation || current?.generation !== generation || Date.now() >= current.until) {
		/** @type {string | undefined} */
		let observed;
		const value = listAllContent(fetch, platform, (key) => {
			observed = key;
		}).then((items) => {
			if (current?.value === value) {
				current.verified = !!generation && observed === generation;
				// A new generation can reach this location ahead of the manifest.
				// Return this request's live results, but don't retain the old catalog.
				if (!current.verified) current.until = 0;
			}
			return cachedSearchIndex(projectSearchCatalog(items, redirects), items);
		});
		current = { generation: generation ?? '', until: Date.now() + 60_000, value, verified: false };
		value.catch(() => {
			if (current?.value === value) current = undefined;
		});
	}
	const catalog = await current.value;
	// Only the assistant limits retrieval to writing. Regular search includes all types for facet counts.
	const needsText =
		'filters' in query ? hasEligibleWriting(catalog, query) : query.text || query.excluded.length;
	if (needsText && platform?.env?.CONTENT_MANIFEST && platform.context)
		await catalog.prepare(platform.env.CONTENT_MANIFEST, platform.context, !!query.text);
	return catalog;
}
/** @param {typeof globalThis.fetch} fetch @param {App.Platform | undefined} platform
 * @param {ReturnType<import('./site-search.js').parseSearchParams>} params @param {string} [generation] */
export async function loadSiteSearch(fetch, platform, params, generation) {
	const started = performance.now();
	const env = platform?.env;
	const key = resultKey(params, generation, env?.CF_VERSION_METADATA?.id);
	let indexed = started;
	let indexMs = 0;
	/** @type {'unused'|'built'|'reused'|'restored'} */
	let indexState = 'unused';
	const { result, cache } = await cachedSearch(
		env?.CONTENT_MANIFEST,
		key,
		platform?.context,
		params,
		async (page, complete) => {
			// Start only after a result-cache miss. Never send the query or run AI speculatively.
			if (!dev && page.terms.text) preloadSearchVectors(platform);
			const catalog = await loadSearchCatalog(fetch, platform, page.terms, generation);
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
			const results = searchCatalog(catalog, range, await semantic);
			if (!dev && page.terms.text) scheduleEmbeddingWarmup(catalog, platform);
			return results;
		},
		() => current?.generation === generation && current?.verified === true
	);
	if (cache === 'hit') indexed = performance.now();
	return {
		...result,
		timing: {
			cache,
			indexState,
			indexMs,
			loadMs: Math.round((indexed - started) * 100) / 100,
			searchMs: Math.round((performance.now() - indexed) * 100) / 100
		}
	};
}
