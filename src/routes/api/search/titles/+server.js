import { json } from '@sveltejs/kit';
import { loadSearchCatalog } from '$lib/server/search-loader.js';

/** @type {import('./$types').RequestHandler} */
export async function GET({ fetch, platform, locals }) {
	// Reuse the public projection and redirects without preparing the full-text index.
	const { records } = await loadSearchCatalog(
		fetch,
		platform,
		{ text: '', excluded: [] },
		locals.searchGeneration
	);
	return json(
		records.map(({ id, title, url, type, year, date, source, tags }) => ({
			id,
			title,
			url,
			type,
			year,
			date: date?.slice(0, 10),
			source,
			tags
		})),
		{ headers: { 'Cache-Control': 'public, max-age=60, s-maxage=86400' } }
	);
}
