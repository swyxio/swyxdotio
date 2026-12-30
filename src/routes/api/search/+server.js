import { json } from '@sveltejs/kit';
import { parseSearchParams } from '$lib/server/site-search.js';
import { loadSiteSearch } from '$lib/server/search-loader.js';
/** @type {import('./$types').RequestHandler} */
export async function GET({ url, fetch, platform, locals }) {
	let params;
	try {
		params = parseSearchParams(url.searchParams);
	} catch {
		return json({ error: 'Invalid search query or filters' }, { status: 400 });
	}
	try {
		const result = await loadSiteSearch(fetch, platform, params, locals.searchGeneration);
		const { years, tags, counts, ...suggestions } = result;
		if (url.searchParams.get('facets') === '1') {
			return json(
				{ years, tags, counts, sources: Object.keys(result.sourceCounts) },
				{ headers: { 'Cache-Control': 'no-store' } }
			);
		}
		// Source counts are shared with the archive; larger year/topic vocabularies stay in the full view.
		const serializing = performance.now();
		const response = json(suggestions, {
			headers: {
				'Cache-Control': 'no-store',
				'X-Search-Cache': result.timing.cache,
				'X-Search-Index': result.timing.indexState,
				'X-Search-Source': result.timing.source,
				'Server-Timing': `lookup;dur=${result.timing.lookupMs}, catalog;dur=${result.timing.loadMs}, search;dur=${result.timing.searchMs}, index;dur=${result.timing.indexMs}`
			}
		});
		response.headers.append(
			'Server-Timing',
			`serialize;dur=${(performance.now() - serializing).toFixed(2)}`
		);
		return response;
	} catch {
		return json(
			{ error: 'Search is temporarily unavailable' },
			{ status: 503, headers: { 'Cache-Control': 'no-store' } }
		);
	}
}
