import { listContent } from './content';
import { listSpeaking } from './local-content';

/**
 * @param {typeof globalThis.fetch | undefined} providedFetch
 * @param {App.Platform | undefined} platform
 * @param {(key:string)=>void} [onManifest]
 * @returns {Promise<import('./types').ContentItem[]>}
 */
export async function listAllContent(providedFetch, platform, onManifest) {
	const blogposts = await listContent(providedFetch, platform?.env?.CONTENT_MANIFEST, {
		context: platform?.context,
		onManifest
	});
	return withSpeaking(blogposts);
}

// Publication must index the posts we just wrote, even while an edge still reads
// the previous KV manifest. Use the same speaking data and stable document order.
/** @param {import('./types').ContentItem[]} blogposts */
export async function withSpeaking(blogposts) {
	const speaking = await listSpeaking();
	return blogposts
		.concat(speaking)
		.sort((a, b) => new Date(b.date).valueOf() - new Date(a.date).valueOf());
}
