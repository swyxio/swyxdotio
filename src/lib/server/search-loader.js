import { hasEligibleWriting } from './search-retrieval.ts';
import { dev } from '$app/environment';
import { semanticMatches, scheduleEmbeddingWarmup } from './search-embeddings.js';
import redirectSource from '../../../_redirects?raw';
import { listAllContent } from '../list-all-content.js';
import {
	cachedSearchIndex,
	projectSearchCatalog,
	searchCatalog,
	parseSearchRedirects
} from './site-search.js';
const redirects = parseSearchRedirects(redirectSource);
/** @type {Promise<ReturnType<typeof cachedSearchIndex>> | undefined} */
let pending;
/** Public server-only catalog, shared by keyword search and the assistant.
 * @param {typeof globalThis.fetch} fetch @param {App.Platform | undefined} platform
 * @param {import('../search-filters.ts').ParsedQuery | Pick<import('../search-filters.ts').ParsedQuery, 'text'|'excluded'>} query */
export async function loadSearchCatalog(fetch, platform, query) {
	// Always consult the established loader lifecycle, including KV generations and expiry.
	// Concurrent calls share the load; a failed load is never retained as an index promise.
	pending ??= listAllContent(fetch, platform)
		.then((items) => cachedSearchIndex(projectSearchCatalog(items, redirects), items))
		.finally(() => {
			pending = undefined;
		});
	const catalog = await pending;
	// Only the assistant limits retrieval to writing. Regular search includes all types for facet counts.
	const needsText =
		'filters' in query ? hasEligibleWriting(catalog, query) : query.text || query.excluded.length;
	if (needsText && platform?.env?.CONTENT_MANIFEST && platform.context)
		await catalog.prepare(platform.env.CONTENT_MANIFEST, platform.context);
	return catalog;
}
/** @param {typeof globalThis.fetch} fetch @param {App.Platform | undefined} platform @param {ReturnType<import('./site-search.js').parseSearchParams>} params */
export async function loadSiteSearch(fetch, platform, params) {
	const started = performance.now();
	const catalog = await loadSearchCatalog(fetch, platform, params.terms);
	const indexed = performance.now();
	const semantic = await semanticMatches(catalog, dev ? undefined : platform, params.terms.text);
	const result = searchCatalog(catalog, params, semantic);
	if (!dev && params.terms.text) scheduleEmbeddingWarmup(catalog, platform);
	return {
		...result,
		timing: {
			loadMs: Math.round((indexed - started) * 100) / 100,
			searchMs: Math.round((performance.now() - indexed) * 100) / 100
		}
	};
}
