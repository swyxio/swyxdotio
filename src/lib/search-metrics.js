import { publicSearchName, verifiedGroup } from './search-cases.js';

// Public project token for swyx.io. Ingestion only. Never use a personal API key here.
const project = 'phc_oQd8AccrjAn2VTSbiaCnBhwWQMBX8jPxi57nF4Kv6Zth';
/** @param {number} ms */
const boundedMs = (ms) => Math.min(60000, Math.max(0, Math.round(ms)));
// Durations only. Never forward a resource URL, header, identifier or arbitrary
// client property. Index time is a subset of search time, which may overlap AI.
const phases = [
	'dispatch_ms',
	'pre_request_ms',
	'dns_ms',
	'connect_ms',
	'tls_ms',
	'request_wait_ms',
	'headers_delay_ms',
	'worker_ms',
	'generation_ms',
	'lookup_ms',
	'serialize_ms',
	'ttfb_ms',
	'download_ms',
	'render_ms',
	'catalog_ms',
	'search_ms',
	'index_ms',
	'open_ms'
];
/** @param {unknown} raw */
export function searchPhases(raw) {
	if (!raw || typeof raw !== 'object') return {};
	const input = /** @type {Record<string,unknown>} */ (raw);
	/** @type {Record<string,number|string>} */
	const result = {};
	for (const key of phases) {
		const ms = input[key];
		if (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 && ms <= 60000)
			result[key] = boundedMs(ms);
	}
	if (
		input.catalog_source === 'projection' ||
		input.catalog_source === 'content' ||
		input.catalog_source === 'unused'
	)
		result.catalog_source = input.catalog_source;
	const state = input.index_state;
	if (typeof state === 'string' && ['built', 'restored', 'reused', 'unused'].includes(state))
		result.index_state = state;
	return result;
}

/** The request order cannot establish whether the engine was cold.
 * @param {{index_state?:unknown,cache?:unknown}} row */
export function engineState(row) {
	if (row.index_state === 'restored' || row.index_state === 'built') return 'cold';
	if (row.index_state === 'reused') return 'warm';
	if (row.cache === 'hit' || row.cache === 'memory') return 'cached';
	return 'unknown';
}

/** @param {{q:string,type?:string}} query
 * @param {{surface:'dialog'|'results'|'probe',status:'ok'|'empty'|'error'|'early'|'wrong_result',duration:number,first?:number,count:number,cache?:string,mode?:string,phases?:unknown}} metric */
export function searchEvent(query, metric) {
	const spans = searchPhases(metric.phases);
	return {
		event: 'site_search_performance',
		uuid: crypto.randomUUID(),
		properties: {
			distinct_id: 'swyx.io-search-' + metric.surface,
			$process_person_profile: false,
			$geoip_disable: true,
			site: 'swyx.io',
			query_group: publicSearchName(query),
			surface: metric.surface,
			status: metric.status,
			duration_ms: boundedMs(metric.duration),
			...spans,
			engine_state: engineState({ index_state: spans.index_state, cache: metric.cache }),
			...(metric.surface === 'dialog' ||
			(metric.surface === 'probe' && (metric.first !== undefined || spans.open_ms !== undefined))
				? {
						browser_stall:
							(metric.status !== 'early' && metric.duration > 1500) ||
							(metric.first ?? 0) > 1000 ||
							Number(spans.open_ms) > 1000
					}
				: {}),
			...(metric.first !== undefined ? { first_result_ms: boundedMs(metric.first) } : {}),
			result_count: Math.max(0, Math.min(10000, Math.trunc(metric.count))),
			cache: ['hit', 'miss', 'bypass', 'memory'].includes(metric.cache ?? '')
				? metric.cache
				: 'none',
			mode: ['hybrid', 'bm25'].includes(metric.mode ?? '') ? metric.mode : 'none'
		}
	};
}

/** @param {(ReturnType<typeof searchEvent>|NonNullable<Awaited<ReturnType<typeof normalizeLookup>>>)[]} events */
export async function captureSearchBatch(events) {
	const response = await fetch('https://us.i.posthog.com/batch/', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ api_key: project, batch: events }),
		signal: AbortSignal.timeout(5000)
	});
	if (!response.ok) throw new Error('Search metrics unavailable (' + response.status + ')');
}

// Rebuild the payload at the trust boundary. No arbitrary properties, IDs or event names.
/** @param {unknown} raw */
export function normalizeTiming(raw) {
	if (!raw || typeof raw !== 'object') return;
	const v = /** @type {Record<string,unknown>} */ (raw);
	const { duration, first, count, status, surface, name, cache, mode } = v;
	if (
		typeof name !== 'string' ||
		(name !== 'other' && publicSearchName({ q: name }) !== name) ||
		(surface !== 'dialog' && surface !== 'results') ||
		(status !== 'ok' && status !== 'empty' && status !== 'error' && status !== 'early') ||
		typeof duration !== 'number' ||
		!Number.isFinite(duration) ||
		duration < 0 ||
		typeof count !== 'number' ||
		!Number.isInteger(count) ||
		count < 0 ||
		(first !== undefined && (typeof first !== 'number' || !Number.isFinite(first) || first < 0))
	)
		return;
	return searchEvent(
		{ q: name },
		{
			duration,
			first,
			count,
			surface,
			status,
			phases: v.phases,
			cache: typeof cache === 'string' ? cache : undefined,
			mode: typeof mode === 'string' ? mode : undefined
		}
	);
}

// Count committed reader searches independently of timing (which can fire
// several times during a single edit). Do not join events to reader identities.
/** @param {unknown} raw @param {()=>Promise<import('./search-cases.js').PublicEntry[]>} getTitles */
export async function normalizeLookup(raw, getTitles) {
	if (!raw || typeof raw !== 'object') return;
	const { name, surface, kind } = /** @type {Record<string, unknown>} */ (raw);
	if (
		kind !== 'lookup' ||
		(surface !== 'dialog' && surface !== 'results') ||
		typeof name !== 'string'
	)
		return;
	let group = publicSearchName({ q: name });
	if (/^(?:writing:|topic:)/.test(name)) {
		group = verifiedGroup(name, await getTitles());
	}
	return {
		event: 'site_search_lookup',
		uuid: crypto.randomUUID(),
		properties: {
			distinct_id: 'swyx.io-search-' + surface,
			$process_person_profile: false,
			$geoip_disable: true,
			site: 'swyx.io',
			query_group: group,
			surface
		}
	};
}
