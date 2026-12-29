import { caseName, publicSearchName, searchCases } from '../search-cases.js';

/** @typedef {ReturnType<typeof import('./site-search.js').parseSearchParams>} Params */
// Cache only canonical dialog requests for a finite public vocabulary. The
// browser always gets no-store. Never write free-form input, filters or errors to KV.
/** @param {Params} params @param {string|undefined} generation @param {string|undefined} version */
export function resultKey(params, generation, version) {
	if (
		!generation ||
		!version ||
		params.page !== 1 ||
		params.limit !== 8 ||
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
 * @param {Params} params @param {(params:Params)=>Promise<Results>} retrieve @param {()=>boolean} [verified] */
export async function cachedSearch(store, key, context, params, retrieve, verified = () => true) {
	if (!key || !store || !context) return { result: await retrieve(params), cache: 'bypass' };
	// Only the dialog reads shared suggestions. Full results and later pages rank together.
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
			value.limit === 8
		)
			page = value;
	} catch {
		/* A bad or unavailable entry must still allow a live search. */
	}
	const hit = !!page;
	if (!page) {
		page = await retrieve({ ...params, q: params.q.toLowerCase() });
		// A budget cap, provider timeout or missing index may give us lexical
		// results. Don't let a temporary degradation displace hybrid ranking.
		if (verified() && page.mode === 'hybrid' && page.total > 0) {
			context.waitUntil(
				store.put(key, JSON.stringify(page), { expirationTtl: 3600 }).catch(() => {})
			);
		}
	}
	return {
		result: {
			...page,
			q: params.q,
			limit: params.limit
		},
		cache: hit ? 'hit' : 'miss'
	};
}
