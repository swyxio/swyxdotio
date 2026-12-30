// Edge caching for dynamic (on-demand) routes on Cloudflare Workers.
//
// Strategy: any GET response that opts in via `Cache-Control: s-maxage=...`
// is stored in the Cloudflare Cache API (`caches.default`). Subsequent
// requests are served from the edge cache in O(1) without re-rendering or
// hitting the GitHub API. Freshness is driven by `s-maxage`, and edits are made
// live after the `/api/revalidate` webhook rolls the KV-backed cache generation.
// Cloudflare Cache API ignores `stale-while-revalidate` on cache.put().
//
// In dev / non-Cloudflare runtimes `caches` is undefined and we no-op.
import { readContentCacheGeneration } from './lib/content-manifest.js';

// Vite supplies DEV; direct Node tests and production Workers default to false.
const dev = import.meta.env?.DEV === true;

// Security headers applied to all SSR/dynamic responses. On Cloudflare Workers
// the `_headers` file only covers static-asset responses (served by the asset
// handler), NOT responses rendered by this Worker — so we set them here to keep
// parity with the old Pages behavior across every page.
const SECURITY_HEADERS = {
	'X-Frame-Options': 'DENY',
	'X-XSS-Protection': '1; mode=block',
	'X-Content-Type-Options': 'nosniff',
	'X-Clacks-Overhead': 'GNU Terry Pratchett'
};

/**
 * Cache API entries keep their shared TTL internally, but public responses must
 * not be recached ahead of the Worker or versioned lookups cannot run.
 * @param {Response} response
 */

function toClientResponse(response, preservePublicCache = false) {
	const clientResponse = new Response(response.body, response);
	if (!preservePublicCache) {
		clientResponse.headers.set('Cache-Control', 'private, max-age=0, no-store');
	}
	return clientResponse;
}

/** @param {URL} url */
export function isVersionedOgRequest(url) {
	return url.pathname.startsWith('/og/') && url.searchParams.has('v');
}

/** @param {URL} url */
export function isPublicReadCountRequest(url) {
	return url.pathname.startsWith('/api/reads/');
}

/** @param {URL} url */
export function isPublicCrawlerDiscoveryRequest(url) {
	return (
		url.pathname === '/sitemap.xml' || url.pathname === '/llms.txt' || url.pathname.endsWith('.md')
	);
}

/** @type {import('@sveltejs/kit').Handle} */
export async function handle({ event, resolve }) {
	// A WebSocket response cannot be cloned, cached, or reconstructed. Presence
	// ingress performs its own origin and public-page validation.
	if (event.request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
		return resolve(event);
	}

	// `caches.default` is Cloudflare-specific; undefined in dev / non-CF runtimes.
	const cache = /** @type {any} */ (globalThis.caches)?.default;
	const cacheUrl = new URL(event.request.url);
	const traceSearch = cacheUrl.pathname === '/api/search' && event.request.method === 'GET';
	const started = traceSearch ? performance.now() : 0;
	let generationMs;
	const privateTools = cacheUrl.pathname === '/tools' || cacheUrl.pathname.startsWith('/tools/');
	const cacheable = !dev && !privateTools && event.request.method === 'GET' && !!cache;
	const preservePublicCache =
		cacheUrl.pathname === '/api/search/titles' ||
		isVersionedOgRequest(cacheUrl) ||
		isPublicReadCountRequest(cacheUrl) ||
		isPublicCrawlerDiscoveryRequest(cacheUrl);
	// Card inputs come exclusively from the registry/manifest. Arbitrary query
	// values (including v) must not force another expensive rasterization.
	// Worker version + content generation below still invalidate changed cards.
	if (cacheUrl.pathname.startsWith('/og/')) cacheUrl.search = '';
	if (
		cacheUrl.pathname === '/api/listContent.json' ||
		cacheUrl.pathname === '/api/latestPosts.json' ||
		cacheUrl.pathname === '/api/search/titles'
	) {
		cacheUrl.search = '';
	}
	if (cacheable) {
		const version = event.platform?.env?.CF_VERSION_METADATA?.id ?? 'local';
		const published = await readContentCacheGeneration(event.platform?.env?.CONTENT_MANIFEST);
		if (traceSearch) generationMs = Math.round(performance.now() - started);
		const generation = published ?? 'initial';
		if (published && event.locals) event.locals.searchGeneration = published;
		cacheUrl.searchParams.set('__swyxCache', `${version}:${generation}`);
	}
	const cacheRequest = new Request(cacheUrl.toString(), event.request);

	// Cache reads must never break the request — fall through to render on any error.
	// Search rankings have their own generation-aware cache and always return no-store.
	if (cacheable && cacheUrl.pathname !== '/api/search') {
		try {
			const hit = await cache.match(cacheRequest);
			if (hit) return toClientResponse(hit, preservePublicCache);
		} catch {
			/* ignore cache read failures */
		}
	}

	const response = await resolve(event);
	// Worker clocks advance around I/O. These overlapping spans explain waits,
	// not billed CPU. Never store per-request timings on an edge-cached response.
	if (traceSearch && generationMs !== undefined) {
		response.headers.append(
			'Server-Timing',
			'generation;dur=' + generationMs + ', worker;dur=' + Math.round(performance.now() - started)
		);
	}
	if (privateTools) {
		response.headers.set('Cache-Control', 'private, no-store');
		response.headers.set('Referrer-Policy', 'no-referrer');
		response.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
	}

	if (cacheUrl.pathname === '/box' || cacheUrl.pathname === '/draw') {
		response.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
	}

	// Apply security headers before caching so the cached copy carries them too.
	for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
		response.headers.set(k, v);
	}
	const deployedCommit = cacheable ? event.platform?.env?.CF_VERSION_METADATA?.tag : undefined;
	if (deployedCommit && /^[a-f0-9]{40}$/i.test(deployedCommit)) {
		response.headers.set('X-Swyx-Commit', deployedCommit);
	}
	// Cached development HTML can outlive its hot-reloaded components and fail hydration.
	if (dev) response.headers.set('Cache-Control', 'no-store');

	if (cacheable && response.status === 200) {
		const cc = response.headers.get('cache-control') || '';
		// only cache responses that explicitly opt in to shared caching
		if (cc.includes('s-maxage')) {
			const toCache = response.clone();
			// IMPORTANT: call waitUntil/put on their owner objects so `this` is bound
			// correctly — destructuring them triggers "Illegal invocation" on Workers.
			const ctx = event.platform?.context;
			try {
				if (ctx?.waitUntil) {
					ctx.waitUntil(cache.put(cacheRequest, toCache));
				} else {
					// best-effort if no execution context is available
					await cache.put(cacheRequest, toCache);
				}
			} catch {
				/* ignore cache write failures */
			}
		}
	}

	return cacheable ? toClientResponse(response, preservePublicCache) : response;
}
