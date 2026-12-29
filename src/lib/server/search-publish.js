import { createHash } from 'node:crypto';
import redirectSource from '../../../_redirects?raw';
import talks from '../../../talks.yml?raw';
import podcasts from '../../../podcasts.yml?raw';
import { withSpeaking } from '../list-all-content.js';
import { createSearchIndex, projectSearchCatalog, parseSearchRedirects } from './site-search.js';
import { writeArtifact } from './search-snapshot.js';
import { VECTOR_SNAPSHOT_KEY, decodeVectorSnapshot, publishMatrix } from './search-embeddings.js';

const redirects = parseSearchRedirects(redirectSource);
// Bump for changes to the projection or passage layout. Local additions can
// ship independently of the GitHub publication generation.
const local = createHash('sha256')
	.update(JSON.stringify([redirectSource, talks, podcasts]))
	.digest('hex');
/** @param {string} generation */
export function projectionKey(generation) {
	return `search-projection:v1:${local}:${generation}`;
}

/** @param {import('../types').ContentItem[]} posts @param {Parameters<ReturnType<typeof createSearchIndex>['publish']>[0]} store @param {string} generation */
export async function publishSearchIndex(posts, store, generation) {
	const items = await withSpeaking(posts);
	const records = projectSearchCatalog(items, redirects);
	const catalog = createSearchIndex(records, items);
	const saved = await catalog.publish(store);
	// Partial embedding coverage must never prevent publishing keyword search.
	let packed = false;
	try {
		const raw = await store.get(VECTOR_SNAPSHOT_KEY);
		if (raw) packed = await publishMatrix(store, saved.key, catalog, decodeVectorSnapshot(raw));
	} catch {
		console.warn('Search matrix unavailable');
	}
	const manifest = JSON.stringify({ ...saved, records });
	await writeArtifact(store, projectionKey(generation), manifest);
	return { ...saved, packed, manifestBytes: new TextEncoder().encode(manifest).length };
}
