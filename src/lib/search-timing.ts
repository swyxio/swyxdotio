import { publicSearchName, readerGroup } from './search-cases.js';
import type { Filters } from './search-filters';

// The results component mounts after client navigation has already loaded its data.
// A direct document load starts at the browser time origin. Only the persistent
// layout's client-side navigation hook updates this number.
let resultsStart = 0;
export function startResultsTimer() {
	resultsStart = performance.now();
}

export function measureSearch(
	query: Filters & { q: string },
	surface: 'dialog' | 'results' = 'dialog',
	start = surface === 'results' ? resultsStart : performance.now()
) {
	const name = publicSearchName(query);
	let first: number | undefined;
	let sent = false;
	return {
		visible() {
			first ??= performance.now() - start;
		},
		finish(
			status: 'ok' | 'empty' | 'error' | 'early',
			count: number,
			cache?: string,
			mode?: string
		) {
			if (sent || (status === 'early' && first === undefined)) return;
			sent = true;
			const duration = performance.now() - start;
			// Keep analytics off the render and navigation paths, including Enter on a title match.
			send({ name, surface, status, duration, first, count, cache, mode });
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
