import { publicSearchName, readerGroup } from './search-cases.js';
import type { Filters } from './search-filters';

// The results component mounts after client navigation has already loaded its data.
// A direct document load starts at the browser time origin. Only the persistent
// layout's client-side navigation hook updates this number.
let resultsStart = 0;
export function startResultsTimer() {
	resultsStart = performance.now();
}

// Match this fetch only. Connection and TLS are subsets of pre-request time.
// A missing Resource Timing entry (e.g. a full buffer) is not a zero.
export function networkPhases(
	entry: PerformanceResourceTiming | undefined,
	dispatched: number,
	headers: number
) {
	if (
		!entry ||
		entry.initiatorType !== 'fetch' ||
		entry.startTime < dispatched ||
		entry.requestStart <= 0 ||
		entry.responseStart < entry.requestStart
	)
		return {};
	const {
		startTime,
		requestStart,
		responseStart,
		domainLookupEnd,
		domainLookupStart,
		connectEnd,
		connectStart,
		secureConnectionStart
	} = entry;
	const server = (name: string) => entry.serverTiming?.find((s) => s.name === name)?.duration;
	return {
		pre_request_ms: requestStart - startTime,
		dns_ms: domainLookupEnd - domainLookupStart,
		connect_ms: connectEnd - connectStart,
		tls_ms: secureConnectionStart > 0 ? connectEnd - secureConnectionStart : undefined,
		request_wait_ms: responseStart - requestStart,
		headers_delay_ms: Math.max(0, headers - responseStart),
		worker_ms: server('worker'),
		generation_ms: server('generation'),
		...(server('lookup') !== undefined ? { lookup_ms: server('lookup') } : {}),
		...(server('serialize') !== undefined ? { serialize_ms: server('serialize') } : {})
	};
}

export function measureSearch(
	query: Filters & { q: string },
	surface: 'dialog' | 'results' = 'dialog',
	start = surface === 'results' ? resultsStart : performance.now()
) {
	const name = publicSearchName(query);
	let first: number | undefined;
	let sent = false;
	let opened: number | undefined;
	let dispatched: number | undefined;
	let headers: number | undefined;
	let received: number | undefined;
	let network = {};

	return {
		opened(ms?: number) {
			opened = ms;
		},
		dispatch() {
			dispatched = performance.now();
		},
		headers() {
			headers = performance.now();
		},
		downloaded(response: Response) {
			received = performance.now();
			if (dispatched === undefined || headers === undefined || !response.url) return;
			const entry = performance.getEntriesByName(response.url, 'resource').at(-1);
			network = networkPhases(entry as PerformanceResourceTiming | undefined, dispatched, headers);
		},
		visible() {
			first ??= performance.now() - start;
		},
		finish(
			status: 'ok' | 'empty' | 'error' | 'early',
			count: number,
			cache?: string,
			mode?: string,
			timing?: {
				loadMs?: number;
				searchMs?: number;
				indexMs?: number;
				indexState?: string;
				source?: string;
			}
		) {
			if (sent || (status === 'early' && first === undefined)) return;
			sent = true;
			const completed = performance.now();
			const duration = completed - start;
			const phases = {
				...network,
				open_ms: opened,
				dispatch_ms: dispatched !== undefined ? dispatched - start : undefined,
				ttfb_ms:
					headers !== undefined && dispatched !== undefined ? headers - dispatched : undefined,
				download_ms:
					received !== undefined && headers !== undefined ? received - headers : undefined,
				render_ms: received !== undefined ? completed - received : undefined,
				catalog_ms: timing?.loadMs,
				search_ms: timing?.searchMs,
				index_ms: timing?.indexMs,
				index_state: timing?.indexState,
				catalog_source: timing?.source
			};
			// Keep analytics off the render and navigation paths, including Enter on a title match.
			send({ name, surface, status, duration, first, count, cache, mode, phases });
		}
	};
}

function send(payload: object) {
	if (
		(navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl ||
		/^(1|yes)$/i.test(navigator.doNotTrack ?? '')
	)
		return;
	void fetch('/api/search/timing', {
		method: 'POST',
		credentials: 'omit',
		referrerPolicy: 'no-referrer',
		keepalive: true,
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(payload)
	}).catch(() => {});
}

// One explicit lookup, never a keystroke or a probe. “All results” is
// counted by its destination, so the same action cannot count on both surfaces.
export function countLookup(
	query: Filters & { q: string },
	items: Parameters<typeof readerGroup>[1],
	surface: 'dialog' | 'results'
) {
	if (!query.q.trim()) return;
	send({ kind: 'lookup', surface, name: readerGroup(query, items) });
}
