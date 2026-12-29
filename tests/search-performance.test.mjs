import assert from 'node:assert/strict';
import test from 'node:test';
import { parseSearchParams } from '../src/lib/server/site-search.js';
import { resultKey, cachedSearch } from '../src/lib/server/search-cache.js';
import { publicSearchName, searchCases, caseName } from '../src/lib/search-cases.js';
import { searchEvent, normalizeTiming } from '../src/lib/search-metrics.js';
import { percentiles, regressions, checkResults } from '../scripts/search-monitor.mjs';
const parse = (query) => parseSearchParams(new URLSearchParams(query));

test('only public canonical requests share results, partitioned by code and publication', () => {
	const args = parse('q=shorter&type=article&limit=8');
	const key = resultKey(args, 'published', 'release');
	assert.ok(key);
	assert.equal(resultKey(parse('q=Shorter&type=article&limit=8'), 'published', 'release'), key);
	assert.equal(resultKey({ ...args, limit: 20 }, 'published', 'release'), key);
	assert.notEqual(resultKey(args, 'edited', 'release'), key);
	assert.notEqual(resultKey(args, 'published', 'next'), key);
	assert.equal(resultKey(args, undefined, 'release'), undefined);
	assert.equal(resultKey(args, 'published', undefined), undefined);
	assert.equal(new Set(searchCases.map(caseName)).size, searchCases.length);
	for (const query of [
		'q=user@example.com',
		'q=games&tag=secret',
		'q=games&before=2025',
		'q=games&source=swyx.io',
		'q=games&page=2&limit=8',
		'q=games&categories=note',
		'q=games&limit=1',
		'q=games&scope=content',
		'q=games+-react',
		'q=games&year=2025'
	]) {
		assert.equal(resultKey(parse(query), 'published', 'release'), undefined, query);
	}
});
test('cached suggestions preserve the top eight, counts and filters for the dialog', async () => {
	const values = new Map();
	const store = { get: async (k) => values.get(k), put: async (k, v) => values.set(k, v) };
	const tasks = [];
	const context = { waitUntil: (p) => tasks.push(p) };
	const args = parse('q=shorter&type=article&limit=8');
	const key = resultKey(args, 'published', 'release');
	const retrieve = async (params, complete) => ({
		...params,
		limit: complete ? 35 : params.limit,
		mode: 'hybrid',
		total: 35,
		results: Array.from({ length: 35 }, (_, i) => ({ id: i }))
	});
	await cachedSearch(store, key, context, args, retrieve, () => false);
	assert.equal(tasks.length, 0, 'an older manifest cannot seed the new publication');
	const first = await cachedSearch(store, key, context, args, retrieve, () => true);
	assert.equal(first.cache, 'miss');
	assert.equal(first.result.limit, 8);
	assert.equal(first.result.results.length, 8);
	await Promise.all(tasks);
	const next = await cachedSearch(store, key, context, args, () =>
		assert.fail('unexpected re-index')
	);
	assert.equal(next.cache, 'hit');
	assert.equal(next.result.results.length, 8);
	assert.equal(next.result.total, 35);
	assert.deepEqual(next.result.results.slice(0, 8), first.result.results);
	assert.equal(next.result.type, 'article');
});
test('All results and later pages use the same ordering as the dialog', async () => {
	const values = new Map();
	const kv = { get: async (k) => values.get(k), put: async (k, v) => values.set(k, v) };
	const pending = [];
	const ctx = { waitUntil: (p) => pending.push(p) };
	const retrieve = async (query, complete) => {
		assert.equal(complete, true);
		assert.equal(query.page, 1);
		return {
			...query,
			mode: 'hybrid',
			total: 35,
			limit: 41,
			results: Array.from({ length: 35 }, (_, id) => ({ id })),
			years: ['2026'],
			sourceCounts: { 'swyx.io': 35 }
		};
	};
	const lookup = async (q, live = () => assert.fail('unexpected rerank')) => {
		const input = parse(q);
		const key = resultKey(input, 'published', 'v1');
		return (await cachedSearch(kv, key, ctx, input, live)).result;
	};
	const query = 'q=shorter&type=article';
	const dialog = await lookup(query + '&limit=8', retrieve);
	await Promise.all(pending);
	const first = await lookup(query);
	const next = await lookup(query + '&page=2');
	assert.deepEqual(dialog.results, first.results.slice(0, 8));
	assert.deepEqual([first.page, first.limit, first.results.length], [1, 20, 20]);
	assert.deepEqual([next.page, next.limit, next.results.length], [2, 20, 15]);
	assert.deepEqual(
		[...first.results, ...next.results].map((x) => x.id),
		Array.from({ length: 35 }, (_, i) => i)
	);
	assert.deepEqual(next.sourceCounts, { 'swyx.io': 35 });
	assert.deepEqual((await lookup(query + '&page=3')).results, []);
	// A partial list must never look like a complete ordering.
	const key = resultKey(parse(query), 'published', 'v1');
	values.set(key, JSON.stringify(first));
	const restored = await lookup(query + '&page=2', retrieve);
	assert.deepEqual(restored.results, next.results);
});

test('damaged entries, lexical fallback and failed writes leave the live path intact', async () => {
	const args = parse('q=games&limit=8');
	const key = resultKey(args, 'published', 'version');
	const tasks = [];
	const context = { waitUntil: (task) => tasks.push(task) };
	const store = {
		get: async () => '{',
		put: async () => {
			throw Error('failed');
		}
	};
	const retrieve = async (params, complete) => ({
		...params,
		limit: complete ? 35 : params.limit,
		mode: 'bm25',
		total: 1,
		results: [{ url: '/games' }]
	});
	const live = await cachedSearch(store, key, context, args, retrieve);
	assert.equal(live.result.results[0].url, '/games');
	assert.equal(tasks.length, 0);
	await cachedSearch(store, key, context, args, async (p) => ({
		...(await retrieve(p)),
		mode: 'hybrid'
	}));
	await Promise.all(tasks);
});
test('timing events never retain arbitrary text, identifiers or free-form filters', () => {
	const metric = {
		surface: 'dialog',
		duration: 36.9,
		first: 3,
		count: 12,
		status: 'ok',
		mode: 'hybrid',
		cache: 'miss'
	};
	const sensitive = 'mail@example.com';
	const data = searchEvent({ q: sensitive, type: 'article', url: sensitive }, metric);
	assert.equal(data.properties.query_group, 'other');
	assert.equal(publicSearchName({ q: 'games', tag: sensitive }), 'other');
	assert.equal(data.properties.duration_ms, 37);
	assert.equal(data.properties.first_result_ms, 3);
	assert.equal(data.properties.$process_person_profile, false);
	assert.ok(!JSON.stringify(data).includes(sensitive));
	const sanitized = normalizeTiming({
		...metric,
		name: 'shorter type:article',
		url: sensitive,
		mode: sensitive,
		cache: sensitive,
		$ip: sensitive
	});
	assert.equal(sanitized.properties.query_group, 'shorter type:article');
	assert.ok(!JSON.stringify(sanitized).includes(sensitive));
	for (const extra of [
		{ name: sensitive },
		{ first: -1 },
		{ count: 1.5 },
		{ duration: Infinity },
		{ status: 'wrong_result' },
		{ surface: 'probe' }
	]) {
		assert.equal(normalizeTiming({ ...metric, name: 'games', ...extra }), undefined);
	}
});
test('monitor uses nearest rank, checks destinations and distinguishes slow and bad results', () => {
	assert.deepEqual(percentiles([10, 200, 25, 600]), { n: 4, p50: 25, p95: 600, max: 600 });
	const good = { total: 1, results: [{ url: '/shorter', type: 'article' }] };
	const item = { q: 'shorter', type: 'article', target: '/shorter' };
	assert.equal(checkResults(item, good), 'ok');
	assert.equal(checkResults({ ...item, type: 'page' }, good), 'wrong_result');
	assert.equal(checkResults({ ...item, target: '/wrong' }, good), 'wrong_result');
	assert.equal(checkResults(item, { total: 0, results: [] }), 'empty');
	assert.equal(checkResults(item, {}), 'error');
	const row = { status: 'ok', ms: 300, round: 1 };
	assert.deepEqual(regressions([row]), []);
	assert.equal(regressions([{ ...row, ms: 910 }]).length, 1);
	assert.equal(regressions([row, { ...row, round: 0, ms: 3500 }]).length, 1);
	assert.equal(regressions([row, { ...row, status: 'error' }]).length, 1);
});

test('reused rankings preserve the original spelling in the search field', async () => {
	const input = parse('q=Games&limit=8');
	const key = resultKey(input, 'published', 'version');
	const kv = {
		get: async () =>
			JSON.stringify({
				page: 1,
				q: 'games',
				total: 1,
				limit: 8,
				type: 'all',
				mode: 'hybrid',
				results: [{ url: '/games' }]
			})
	};
	const { result, cache } = await cachedSearch(kv, key, { waitUntil() {} }, input, () =>
		assert.fail('expected a cache hit')
	);
	assert.equal(cache, 'hit');
	assert.equal(result.q, 'Games');
});

test('a chunked search metric is cancelled as soon as it crosses the byte limit', async () => {
	const { readSearchJson } = await import('../src/lib/server/search-json.js');
	let cancelled = false;
	const body = new ReadableStream({
		start(controller) {
			controller.enqueue(new Uint8Array(320));
			controller.enqueue(new Uint8Array(225));
		},
		cancel() {
			cancelled = true;
		}
	});
	const req = new Request('https://swyx.io/api/search/timing', {
		method: 'POST',
		body,
		duplex: 'half'
	});
	await assert.rejects(readSearchJson(req, 512), /body-size/);
	assert.equal(cancelled, true);
});
