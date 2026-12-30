import { error } from '@sveltejs/kit';
import { readContentManifest } from '$lib/content-manifest.js';
import { resolveArticleCard } from '$lib/og/article.js';
import { fetchCardImage } from '$lib/og/images.js';
import { notebookCardHead, renderNotebookCard } from '$lib/og/render.js';

export const prerender = false;

/** @type {import('./$types').RequestHandler} */
export async function HEAD({ params, platform }) {
	const manifest = await readContentManifest(platform?.env?.CONTENT_MANIFEST);
	if (!resolveArticleCard(manifest, params.slug)) throw error(404, 'Unknown article');
	return notebookCardHead();
}

/** @type {import('./$types').RequestHandler} */
export async function GET({ params, platform }) {
	const manifest = await readContentManifest(platform?.env?.CONTENT_MANIFEST);
	const card = resolveArticleCard(manifest, params.slug);
	if (!card) throw error(404, 'Unknown article');

	const article = manifest?.blogposts.find((item) => item.slug === params.slug && !item.isPrivate);
	card.image = await fetchCardImage(article?.image, globalThis.fetch);
	const response = await renderNotebookCard(card);
	if (article?.image && !card.image) {
		// A transient cover failure must not make a text-only card immutable.
		response.headers.set('Cache-Control', 'public, max-age=60, s-maxage=60');
		response.headers.set('X-OG-Image', 'unavailable');
	}
	return response;
}
