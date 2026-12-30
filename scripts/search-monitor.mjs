import { readFileSync } from 'node:fs';
// Run from anywhere with Node 22. No API credentials, local index or test browser required.
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { caseName, searchCases } from '../src/lib/search-cases.js';
import { captureSearchBatch, searchEvent, engineState } from '../src/lib/search-metrics.js';

// Mix article/slug, subject, filtered podcast and a body-only phrase.
// Include an uncached control so an index failure can't hide behind popular results.
export const probes = [...searchCases.slice(0, 10), { q: 'make it shorter', target: '/shorter' }];

// Vary which lookup goes first every half hour, keeping the same order for repeats.
export function probeOrder(queries, slot = Math.floor(Date.now() / 1_800_000)) {
	const shift = slot % queries.length;
	return [...queries.slice(shift), ...queries.slice(0, shift)];
}

// Allow only known phases and bounded durations into synthetic metrics.
export function probeTimings(headers) {
	const values = {};
	const source = headers.get('x-search-source');
	if (['projection', 'content', 'unused'].includes(source)) values.catalog_source = source;
	const state = headers.get('x-search-index');
	if (['built', 'restored', 'reused', 'unused'].includes(state)) values.index_state = state;
	for (const part of (headers.get('server-timing') ?? '').split(',')) {
		const match =
			/^(worker|generation|lookup|catalog|search|index|serialize);dur=(\d+(?:\.\d+)?)$/.exec(
				part.trim()
			);
		if (match && Number(match[2]) <= 60000) values[match[1] + '_ms'] = Number(match[2]);
	}
	return values;
}

// The gap includes connection setup, transit, edge scheduling and isolate startup.
export function addResidual(row) {
	if (Number.isFinite(row.ttfb_ms) && Number.isFinite(row.worker_ms))
		row.unattributed_ms = Math.max(0, Math.round(row.ttfb_ms - row.worker_ms));
}

export function percentiles(values) {
	const sorted = values.slice().sort((a, b) => a - b);
	const at = (p) => sorted[Math.ceil(sorted.length * p) - 1];
	return { n: sorted.length, p50: at(0.5), p95: at(0.95), max: sorted.at(-1) };
}
export function engineCoverage(rows) {
	const groups = ['cold', 'warm', 'cached', 'unknown'];
	const samples = Object.fromEntries(
		groups.map((state) => [
			state,
			percentiles(rows.filter((r) => engineState(r) === state).map((r) => r.ms ?? r.done))
		])
	);
	return { ...samples, cold_coverage: samples.cold.n ? 'sampled' : 'unobserved' };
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
		row.ttfb_ms = Math.round(performance.now() - start);
		row.http = response.status;
		if (response.ok) {
			const data = await response.json();
			row.status = checkResults(item, data);
			row.top = data.results?.[0]?.url;
			row.count = data.total || 0;
			row.cache = response.headers.get('x-search-cache') || 'none';
			row.mode = data.mode;
			Object.assign(row, probeTimings(response.headers));
			addResidual(row);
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

// Release mode is deliberately independent of the half-hour monitoring slot.
export function releaseOptions(argv) {
	const index = argv.indexOf('--compare');
	const release = argv.includes('--release') || index >= 0;
	if (release && argv.includes('--posthog'))
		throw new Error('Release comparisons run without reporting');
	if (index >= 0 && (!argv[index + 1] || argv[index + 1].startsWith('--')))
		throw new Error('Provide a previous JSON report after --compare');
	const baseline = index < 0 ? undefined : JSON.parse(readFileSync(argv[index + 1], 'utf8'));
	return { release, baseline };
}

export function releaseSummary(rows, baseline) {
	const successful = rows.filter((row) => row.status === 'ok');
	const groups = new Map();
	for (const row of successful) {
		const key =
			engineState(row) + '/' + (row.cache || 'unknown') + '/' + (row.index_state || 'unknown');
		const group = groups.get(key) ?? [];
		group.push(row.ms ?? row.done);
		groups.set(key, group);
	}
	const samples = Object.fromEntries([...groups].map(([key, list]) => [key, percentiles(list)]));
	const warnings = [];
	if (successful.some((r) => engineState(r) === 'unknown'))
		warnings.push('Missing index and cache observations');
	if (!successful.some((row) => engineState(row) === 'cold'))
		warnings.push('No cold index observed');
	if (successful.length !== rows.length) warnings.push('Incomplete run');
	if (baseline) {
		const before = baseline.rows;
		if (!baseline.release || !Array.isArray(before) || !before.length || !baseline.samples)
			throw new Error('Expected a release report');
		if (
			before.length !== rows.length ||
			rows.some(
				(r, i) =>
					r.name !== before[i].name ||
					r.position !== before[i].position ||
					r.round !== before[i].round ||
					typeof r.ms !== typeof before[i].ms
			)
		)
			warnings.push('Different surface, order or sample count');
		if (!before.some((r) => r.status === 'ok' && engineState(r) === 'cold'))
			warnings.push('No cold index in baseline');
		if (
			rows.some(
				(r, i) =>
					r.cache !== before[i]?.cache ||
					r.index_state !== before[i]?.index_state ||
					r.status !== before[i]?.status
			)
		)
			warnings.push('Cache, index or completion states differ at matching positions');
	}
	const comparable = !!baseline && !warnings.length;
	const changes = comparable
		? Object.fromEntries(
				Object.entries(samples).map(([key, current]) => {
					const previous = baseline.samples[key];
					if (
						!previous ||
						previous.n !== current.n ||
						!Number.isFinite(previous.p50) ||
						!Number.isFinite(previous.p95)
					)
						throw new Error('Inconsistent baseline groups');
					return [
						key,
						{ n: current.n, p50_ms: current.p50 - previous.p50, p95_ms: current.p95 - previous.p95 }
					];
				})
			)
		: undefined;
	return { release: true, samples, warnings, comparable, changes };
}

export async function monitor({
	release = false,
	baseline,
	base = 'https://swyx.io',
	rounds = 2,
	report = false
} = {}) {
	if (release && report) throw new Error('Release comparisons run without reporting');
	if (report && base !== 'https://swyx.io') throw new Error('Only report production probes');
	if (!Number.isInteger(rounds) || rounds < 2 || rounds > 10) throw new Error('Use 2–10 rounds');
	const rows = [];
	const batch = [];
	const order = probeOrder(probes, release ? 0 : undefined);
	for (let i = 0; i < rounds; i++) {
		for (const [offset, item] of order.entries()) {
			const row = await timeQuery(item, i, base);
			row.position = offset + 1;
			rows.push(row);
			const event = searchEvent(item, {
				surface: 'probe',
				status: row.status,
				count: row.count,
				duration: row.ms,
				cache: row.cache,
				mode: row.mode,
				phases: row
			});
			event.properties.round = i;
			event.properties.probe_position = row.position;

			event.properties.sample_kind = 'api';
			event.timestamp = new Date().toISOString();
			batch.push(event);
		}
	}
	const failures = regressions(rows);
	const coverage = engineCoverage(rows);
	for (const event of batch) event.properties.cold_coverage = coverage.cold_coverage;
	if (report) {
		try {
			await captureSearchBatch(batch);
		} catch {
			failures.push('PostHog ingestion failed');
		}
	}
	return {
		...(release ? releaseSummary(rows, baseline) : {}),
		first: percentiles(rows.filter((row) => !row.round).map((row) => row.ms)),
		repeat: percentiles(rows.filter((row) => row.round).map((row) => row.ms)),
		failures,
		coverage,
		rows
	};
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const report = await monitor({
		...releaseOptions(process.argv),
		base: process.env.SEARCH_BASE,
		rounds: Number(process.env.SEARCH_ROUNDS || 2),
		report: process.argv.includes('--posthog')
	});
	console.log(JSON.stringify(report, null, 2));
	if (report.failures.length) process.exitCode = 1;
}
