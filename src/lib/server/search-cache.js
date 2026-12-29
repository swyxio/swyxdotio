import { caseName, publicSearchName, searchCases } from '../search-cases.js';

/** @typedef {ReturnType<typeof import('./site-search.js').parseSearchParams>} Params */
// Cache only canonical searches for a finite public vocabulary. The
// browser always gets no-store. Never write free-form input, filters or errors to KV.
/** @param {Params} params @param {string|undefined} generation @param {string|undefined} version */
export function resultKey(params, generation, version) {
	if (
		(params.sort && params.sort !== 'relevance') ||
		!generation ||
		!version ||
		(params.limit !== 20 && !(params.limit === 8 && params.page === 1)) ||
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
 * @param {Params} params @param {(params:Params, complete:boolean)=>Promise<Results>} retrieve @param {()=>boolean} [verified] */
export async function cachedSearch(store, key, context, params, retrieve, verified = () => true) {
	if (!key || !store || !context) return { result: await retrieve(params, false), cache: 'bypass' };
	// Store one complete ranking. Paging a cached first page against a freshly
	// updated vector index could show a result twice or skip it entirely.
	/** @type {Results | undefined} */
	let ranking;
	try {
		const raw = await store.get(key, { cacheTtl: 60 });
		const value = raw && JSON.parse(raw);
		if (
			value?.mode === 'hybrid' &&
			Array.isArray(value.results) &&
			value.q === params.q.toLowerCase() &&
			value.type === params.type &&
			value.page === 1 &&
			value.results.length === value.total &&
			value.total > 0
		)
			ranking = value;
	} catch {
		/* A bad or unavailable entry must still allow a live search. */
	}
	const hit = !!ranking;
	if (!ranking) {
		ranking = await retrieve({ ...params, q: params.q.toLowerCase(), page: 1 }, true);
		// A budget cap, provider timeout or missing index may give us lexical
		// results. Don't let a temporary degradation displace hybrid ranking.
		if (
			verified() &&
			ranking.mode === 'hybrid' &&
			ranking.total > 0 &&
			ranking.results.length === ranking.total
		) {
			context.waitUntil(
				store.put(key, JSON.stringify(ranking), { expirationTtl: 3600 }).catch(() => {})
			);
		}
	}
	const start = (params.page - 1) * params.limit;
	return {
		result: {
			...ranking,
			page: params.page,
			results: ranking.results.slice(start, start + params.limit),
			q: params.q,
			limit: params.limit
		},
		cache: hit ? 'hit' : 'miss'
	};
}
