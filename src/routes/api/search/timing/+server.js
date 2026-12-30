import { readSearchJson } from '$lib/server/search-json.js';
import { hasAnalyticsOptOut } from '$lib/read-analytics.js';
import { isAutomatedRead, isSameOriginRead } from '$lib/read-counter.js';
import { captureSearchBatch, normalizeTiming, normalizeLookup } from '$lib/search-metrics.js';

/** @type {import('./$types').RequestHandler} */
export async function POST({ url, platform, request, getClientAddress, fetch }) {
	const empty = (status = 204) =>
		new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });
	if (!isSameOriginRead(request)) return empty(403);
	if (hasAnalyticsOptOut(request) || isAutomatedRead(request)) return empty();
	const limiter = platform?.env?.SEARCH_METRICS_RATE_LIMITER;
	if (limiter && !(await limiter.limit({ key: getClientAddress() })).success) return empty(429);
	let payload;
	try {
		const raw = await readSearchJson(request, 1024);
		if (raw?.kind === 'lookup') {
			if (url.hostname === 'swyx.io' && platform?.context) {
				// Only newly discovered topics require a catalog check. It is
				// an edge-cached, public projection independent of browser state.
				platform.context.waitUntil(
					normalizeLookup(raw, async () => {
						const response = await fetch('/api/search/titles', { credentials: 'omit' });
						if (!response.ok) return [];
						return response.json();
					})
						.then((event) => event && captureSearchBatch([event]))
						.catch(() => {
							console.warn('Search popularity unavailable');
						})
				);
			}
			return empty();
		}
		payload = normalizeTiming(raw);
	} catch {
		return empty(400);
	}
	if (!payload) return empty(400);
	if (url.hostname !== 'swyx.io' || !platform?.context) return empty();
	// Never forward the request, IP, referer, cookie, query parameters or user agent.
	platform.context.waitUntil(
		captureSearchBatch([payload]).catch(() => {
			console.warn('Search metrics unavailable');
		})
	);
	return empty();
}
