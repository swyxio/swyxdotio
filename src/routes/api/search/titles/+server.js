import { json } from '@sveltejs/kit';
import { loadSearchTitles, articleAliases } from '$lib/server/search-loader.js';

/** @type {import('./$types').RequestHandler} */
export async function GET({ fetch, platform, locals }) {
	// Reuse the public projection and redirects without preparing the full-text index.
	const records = await loadSearchTitles(fetch, platform, locals.searchGeneration);
	if (!records) return json([], { status: 503, headers: { 'Cache-Control': 'no-store' } });
	return json(
		records.map((record) => {
			const { id, title, url, type, year, date, source, tags } = record;
			return {
				aliases: articleAliases(record),
				id,
				title,
				url,
				type,
				year,
				date: date?.slice(0, 10),
				source,
				tags
			};
		}),
		{
			headers: {
				...(locals.searchGeneration ? { 'X-Search-Generation': locals.searchGeneration } : {}),
				'Cache-Control': locals.searchGeneration ? 'public, max-age=60, s-maxage=86400' : 'no-store'
			}
		}
	);
}
