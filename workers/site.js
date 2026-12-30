import site from '../.svelte-kit/cloudflare/_worker.js';

// The adapter sends every immutable path to ASSETS, bypassing the SvelteKit
// hooks. Its wildcard _headers rule also makes missing chunks immutable. A
// release can briefly serve the document before the corresponding entries.
export default {
	...site,
	async fetch(request, env, context) {
		const response = await site.fetch(request, env, context);
		if (response.status < 400 || !new URL(request.url).pathname.startsWith('/_app/immutable/'))
			return response;
		const failure = new Response(response.body, response);
		failure.headers.set('Cache-Control', 'no-store');
		return failure;
	}
};
