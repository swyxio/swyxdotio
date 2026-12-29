import { caseName, publicSearchName, searchCases } from '../search-cases.js';

/** @typedef {ReturnType<typeof import('./site-search.js').parseSearchParams>} Params */
// Cache only canonical first-page requests for a finite public vocabulary. The
// browser always gets no-store. Never write free-form input, filters or errors to KV.
/** @param {Params} params @param {string|undefined} generation @param {string|undefined} version */
export function resultKey(params, generation, version) {
	if (
		!generation ||
		!version ||
		params.page !== 1 ||
		![8, 20].includes(params.limit) ||
		params.scope !== 'all' ||
		params.categories.length
	)
		return;
	const name = publicSearchName(params);
	if (name === 'other') return;
	// A type token inside q must not collide with a separate type parameter.
	const entry = searchCases.find((item) => caseName(item) === name);
	if (!entry || entry.q !== params.q.toLowerCase() || (entry.type ?? 'all') !== params.type) return;
	return `search-result:${version}:${generation}:${name}`;
}

/** @typedef {ReturnType<typeof import('./site-search.js').searchCatalog>} Results */
/** @param {NonNullable<App.Platform['env']>['CONTENT_MANIFEST']} store @param {string|undefined} key @param {App.Platform['context']} context
 * @param {Params} params @param {(params:Params)=>Promise<Results>} retrieve */
export async function cachedSearch(store, key, context, params, retrieve) {
	if (!key || !store || !context) return { result: await retrieve(params), cache: 'bypass' };
	// Both views use the same ranking and facets. Reuse the first page for the dialog.
	/** @type {Results | undefined} */
	let page;
	try {
		const raw = await store.get(key, { cacheTtl: 60 });
		const value = raw && JSON.parse(raw);
		if (
			value?.mode === 'hybrid' &&
			Array.isArray(value.results) &&
			value.q === params.q.toLowerCase() &&
			value.type === params.type &&
			value.limit === 20
		)
			page = value;
	} catch {
		/* A bad or unavailable entry must still allow a live search. */
	}
	const hit = !!page;
	if (!page) {
		page = await retrieve({ ...params, q: params.q.toLowerCase(), limit: 20 });
		// A budget cap, provider timeout or missing index may give us lexical
		// results. Don't let a temporary degradation displace hybrid ranking.
		if (page.mode === 'hybrid' && page.total > 0) {
			context.waitUntil(
				store.put(key, JSON.stringify(page), { expirationTtl: 3600 }).catch(() => {})
			);
		}
	}
	return {
		result: {
			...page,
			q: params.q,
			limit: params.limit,
			results: page.results.slice(0, params.limit)
		},
		cache: hit ? 'hit' : 'miss'
	};
}
