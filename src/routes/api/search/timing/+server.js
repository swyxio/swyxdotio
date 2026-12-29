import { hasAnalyticsOptOut } from '$lib/read-analytics.js';
import { isAutomatedRead, isSameOriginRead } from '$lib/read-counter.js';
import { captureSearchBatch, normalizeTiming } from '$lib/search-metrics.js';

/** @type {import('./$types').RequestHandler} */
export async function POST({ url, platform, request, getClientAddress }) {
	const empty = (status = 204) =>
		new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });
	if (!isSameOriginRead(request)) return empty(403);
	if (hasAnalyticsOptOut(request) || isAutomatedRead(request)) return empty();
	if (Number(request.headers.get('content-length')) > 512) return empty(400);
	const raw = await request.text().catch(() => '');
	if (raw.length > 512) return empty(400);
	let payload;
	try {
		payload = normalizeTiming(JSON.parse(raw));
	} catch {
		return empty(400);
	}
	if (!payload) return empty(400);
	if (url.hostname !== 'swyx.io' || !platform?.context) return empty();
	const limiter = platform.env?.SEARCH_METRICS_RATE_LIMITER;
	if (limiter && !(await limiter.limit({ key: getClientAddress() })).success) return empty(429);
	// Never forward the request, IP, referer, cookie, query parameters or user agent.
	platform.context.waitUntil(
		captureSearchBatch([payload]).catch(() => {
			console.warn('Search metrics unavailable');
		})
	);
	return empty();
}
