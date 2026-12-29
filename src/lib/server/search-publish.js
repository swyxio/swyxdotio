import redirectSource from '../../../_redirects?raw';
import { withSpeaking } from '../list-all-content.js';
import { createSearchIndex, projectSearchCatalog, parseSearchRedirects } from './site-search.js';

const redirects = parseSearchRedirects(redirectSource);

/** @param {import('../types').ContentItem[]} posts @param {Parameters<ReturnType<typeof createSearchIndex>['publish']>[0]} store */
export async function publishSearchIndex(posts, store) {
	const items = await withSpeaking(posts);
	const catalog = createSearchIndex(projectSearchCatalog(items, redirects), items);
	return catalog.publish(store);
}
