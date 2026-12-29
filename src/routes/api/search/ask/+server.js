import { readContentCacheGeneration } from '$lib/content-manifest.js';
import { dev } from '$app/environment';
import { handleAssistantSearch } from '$lib/server/search-assistant.js';
import { loadSearchCatalog } from '$lib/server/search-loader.js';
import { semanticMatches, SEARCH_DEADLINES_MS } from '$lib/server/search-embeddings.js';
import { reserveAiBudget } from '$lib/server/ai-budget.js';

/** @type {import('./$types').RequestHandler} */
export async function POST({ request, url, fetch, platform }) {
	return handleAssistantSearch(request, url, platform?.env, {
		dev,
		loadCatalog: async (query) =>
			loadSearchCatalog(
				fetch,
				platform,
				query,
				(await readContentCacheGeneration(platform?.env?.CONTENT_MANIFEST)) ?? undefined
			),
		// A cold vector lookup can outlast the typeahead window.
		// Bound it independently of the answer reservation and generation timers.
		semantic: (catalog, text) =>
			semanticMatches(catalog, platform, text, SEARCH_DEADLINES_MS.assistant),
		reserveBudget: reserveAiBudget
	});
}
