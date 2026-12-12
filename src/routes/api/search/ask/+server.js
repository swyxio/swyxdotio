import { dev } from '$app/environment';
import { handleAssistantSearch } from '$lib/server/search-assistant.js';
import { loadSearchCatalog } from '$lib/server/search-loader.js';
import { semanticMatches } from '$lib/server/search-embeddings.js';
import { reserveAiBudget } from '$lib/server/ai-budget.js';

/** @type {import('./$types').RequestHandler} */
export async function POST({ request, url, fetch, platform }) {
	return handleAssistantSearch(request, url, platform?.env, {
		dev,
		loadCatalog: (query) => loadSearchCatalog(fetch, platform, query),
		// A cold vector lookup can outlast the 900 ms typeahead window.
		// Bound it independently of the answer reservation and generation timers.
		semantic: (catalog, text) => semanticMatches(catalog, platform, text, 5000),
		reserveBudget: reserveAiBudget
	});
}
