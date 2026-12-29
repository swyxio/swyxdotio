import { publicSearchName } from './search-cases.js';
import type { Filters } from './search-filters';

export function measureSearch(
	query: Filters & { q: string },
	surface: 'dialog' | 'results' = 'dialog',
	start = performance.now()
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
			if (
				(navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl ||
				/^(1|yes)$/i.test(navigator.doNotTrack ?? '')
			)
				return;
			const duration = performance.now() - start;
			// Keep analytics off the render and navigation paths, including Enter on a title match.
			void fetch('/api/search/timing', {
				method: 'POST',
				credentials: 'omit',
				referrerPolicy: 'no-referrer',
				keepalive: true,
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ name, surface, status, duration, first, count, cache, mode })
			}).catch(() => {});
		}
	};
}
