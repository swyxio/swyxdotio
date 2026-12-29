// Run from anywhere with Node 22. No API credentials, local index or test browser required.
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { caseName, searchCases } from '../src/lib/search-cases.js';
import { captureSearchBatch, searchEvent } from '../src/lib/search-metrics.js';

// Mix article/slug, subject, filtered podcast and a body-only phrase.
// Include an uncached control so an index failure can't hide behind popular results.
export const probes = [...searchCases.slice(0, 10), { q: 'make it shorter', target: '/shorter' }];

export function percentiles(values) {
	const sorted = values.slice().sort((a, b) => a - b);
	const at = (p) => sorted[Math.ceil(sorted.length * p) - 1];
	return { n: sorted.length, p50: at(0.5), p95: at(0.95), max: sorted.at(-1) };
}
export function checkResults(item, data) {
	if (!Array.isArray(data?.results) || !Number.isInteger(data.total)) return 'error';
	if (!data.results.length) return 'empty';
	if (item.type && data.results.some((row) => row.type !== item.type)) return 'wrong_result';
	if (item.target && data.results[0].url.split('#')[0] !== item.target) return 'wrong_result';
	return 'ok';
}
async function timeQuery(item, round, base) {
	const params = new URLSearchParams({ q: item.q });
	if (item.type) params.set('type', item.type);
	params.set('limit', '8');
	const start = performance.now();
	const row = { name: caseName(item), round, status: 'error', count: 0, ms: 0 };
	try {
		const response = await fetch(new URL('/api/search?' + params, base), {
			signal: AbortSignal.timeout(12000)
		});
		row.http = response.status;
		if (response.ok) {
			const data = await response.json();
			row.status = checkResults(item, data);
			row.top = data.results?.[0]?.url;
			row.count = data.total || 0;
			row.cache = response.headers.get('x-search-cache') || 'none';
			row.mode = data.mode;
		}
	} catch (error) {
		row.reason = error.name;
	}
	row.ms = Math.round(performance.now() - start);
	return row;
}

export function regressions(rows) {
	const problems = [];
	for (const row of rows) {
		if (row.status !== 'ok')
			problems.push(row.name + ' ' + row.status + ' ' + (row.top || row.http || row.reason));
	}
	const warm = rows.filter((r) => r.round > 0);
	if (percentiles(warm.map((r) => r.ms)).p95 > 900) problems.push('repeat p95 above 900 ms');
	if (rows.some((r) => r.ms > 3000)) problems.push('a search exceeded 3000 ms');
	return problems;
}

export async function monitor({ base = 'https://swyx.io', rounds = 2, report = false } = {}) {
	if (report && base !== 'https://swyx.io') throw new Error('Only report production probes');
	if (!Number.isInteger(rounds) || rounds < 2 || rounds > 10) throw new Error('Use 2–10 rounds');
	const rows = [];
	const batch = [];
	for (let i = 0; i < rounds; i++) {
		for (const item of probes) {
			const row = await timeQuery(item, i, base);
			rows.push(row);
			const event = searchEvent(item, {
				surface: 'probe',
				status: row.status,
				count: row.count,
				duration: row.ms,
				cache: row.cache,
				mode: row.mode
			});
			event.properties.round = i;
			event.properties.sample_kind = 'api';
			event.timestamp = new Date().toISOString();
			batch.push(event);
		}
	}
	const failures = regressions(rows);
	if (report) {
		try {
			await captureSearchBatch(batch);
		} catch {
			failures.push('PostHog ingestion failed');
		}
	}
	return {
		first: percentiles(rows.filter((row) => !row.round).map((row) => row.ms)),
		repeat: percentiles(rows.filter((row) => row.round).map((row) => row.ms)),
		failures,
		rows
	};
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const report = await monitor({
		base: process.env.SEARCH_BASE,
		rounds: Number(process.env.SEARCH_ROUNDS || 2),
		report: process.argv.includes('--posthog')
	});
	console.log(JSON.stringify(report, null, 2));
	if (report.failures.length) process.exitCode = 1;
}
