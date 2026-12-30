import assert from 'node:assert/strict';
import test from 'node:test';
import { create, insert, search } from '@orama/orama';
import {
	createSearchIndex,
	searchCatalog,
	projectSearchCatalog,
	parseSearchParams
} from '../src/lib/server/site-search.js';
import { resultKey, cachedSearch } from '../src/lib/server/search-cache.js';
import { publicSearchName, searchCases, caseName } from '../src/lib/search-cases.js';
import { searchEvent, normalizeTiming } from '../src/lib/search-metrics.js';
import {
	engineCoverage,
	percentiles,
	regressions,
	checkResults,
	probes,
	probeOrder,
	probeTimings,
	releaseSummary,
	releaseOptions,
	addResidual
} from '../scripts/search-monitor.mjs';
const parse = (query) => parseSearchParams(new URLSearchParams(query));

test('the lazy passage index preserves stock Orama hit order and BM25 scores', () => {
	const items = [
		{
			title: 'Learning in public',
			slug: 'learning',
			tags: ['Teaching'],
			content:
				'## Practice\n\nLearning learning, practice in public.\n\n## Posts\n\nWriting publicly works.'
		},
		{
			title: 'Learning in private',
			slug: 'private-learning',
			content: 'Practice, practice, practice. GPT-6.3.'
		},
		{ title: 'Café 中文', slug: 'unicode', content: 'Publicly teaching GPT-6.2. GPT-6.2.' }
	];
	const catalog = createSearchIndex(projectSearchCatalog(items), items);
	assert.equal(catalog.engineReady, false);
	const engine = catalog.engine;
	assert.equal(catalog.engineReady, true);
	assert.equal(catalog.engine, engine);
	const reference = create({
		schema: engine.schema,
		sort: { enabled: false },
		components: { tokenizer: { language: 'english', tokenize: engine.tokenizer.tokenize } }
	});
	for (const { id, record, heading, text } of catalog.passages) {
		insert(reference, {
			id,
			title: record.title,
			heading,
			body: text,
			topics: record.tags.join(' '),
			path: record.url
		});
	}
	for (const [term, tolerance] of [
		['learn', 0],
		['learning public', 0],
		['teaching', 0],
		['learing', 2],
		['6.3', 0],
		['practice', 0],
		['中文', 0],
		['café', 0],
		['nothinghere', 0]
	]) {
		const query = { term, tolerance, limit: 100 };
		const hits = (db) => search(db, query).hits.map(({ id, score }) => [id, score]);
		const expected = hits(reference);
		if (term !== 'nothinghere') assert.ok(expected.length, term);
		assert.deepEqual(hits(engine), expected, term);
	}
});

test('constructor counts as a word even when it names an inherited property', () => {
	const items = [
		{ title: 'Classes', slug: 'classes', content: 'Constructor initializer.' },
		{ title: 'Objects', slug: 'objects', content: 'The constructor initializer creates an object.' }
	];
	const engine = createSearchIndex(projectSearchCatalog(items), items).engine;
	const scores = (term) =>
		search(engine, { term, properties: ['body'] }).hits.map(({ id, score }) => [id, score]);
	assert.equal(scores('constructor').length, 2);
	assert.deepEqual(scores('constructor'), scores('initializer'));
});

test('the first probe rotates through the set with stable order inside a run', () => {
	const original = probes.slice();
	const leads = probes.map((_, slot) => {
		const order = probeOrder(probes, slot);
		assert.deepEqual(new Set(order), new Set(original));
		assert.deepEqual(probeOrder(probes, slot + probes.length), order);
		return order[0];
	});
	assert.deepEqual(leads, original);
	assert.deepEqual(probes, original);
});
test('synthetic metrics accept only server phase times and known index states', () => {
	const headers = new Headers({
		'X-Search-Index': 'built',
		'Server-Timing': 'catalog;dur=151.2, search;dur=23, ignored;dur=900'
	});
	assert.deepEqual(probeTimings(headers), {
		index_state: 'built',
		catalog_ms: 151.2,
		search_ms: 23
	});
	headers.set('x-search-index', 'arbitrary');
	headers.set(
		'server-timing',
		'othercatalog;dur=7, search;dur=-1, catalog;dur=1000000, search;dur=2;desc=private'
	);
	assert.deepEqual(probeTimings(headers), {});
	assert.deepEqual(probeTimings(new Headers()), {});
});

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

test('reader and Chromium stalls keep bounded same-request phases only', () => {
	const phases = {
		index_state: 'restored',
		catalog_ms: 217.6,
		index_ms: 90,
		search_ms: 270,
		dispatch_ms: 84,
		ttfb_ms: 1530,
		download_ms: 4,
		render_ms: 22,
		url: 'secret',
		body: 'secret',
		foo: 42,
		$ip: 'secret',
		open_ms: -1
	};
	const data = {
		name: 'games',
		surface: 'dialog',
		duration: 1640,
		first: 7,
		count: 2,
		cache: 'miss',
		mode: 'hybrid',
		status: 'ok',
		phases
	};
	const event = normalizeTiming(data);
	assert.equal(event.properties.browser_stall, true);
	assert.equal(event.properties.index_state, 'restored');
	assert.equal(event.properties.catalog_ms, 218);
	assert.equal(event.properties.render_ms, 22);
	assert.equal(event.properties.open_ms, undefined);
	assert.equal(event.properties.foo, undefined);
	assert.ok(!JSON.stringify(event).includes('secret'));
	const probe = searchEvent(
		{ q: 'games' },
		{ ...data, surface: 'probe', first: 1100, duration: 1200 }
	);
	assert.equal(probe.properties.browser_stall, true);
	const timeout = searchEvent(
		{ q: 'games' },
		{ surface: 'probe', status: 'error', duration: 10007, count: 0, phases: { open_ms: 10007 } }
	);
	assert.equal(timeout.properties.browser_stall, true);
	assert.equal(timeout.properties.first_result_ms, undefined);
	assert.equal(timeout.properties.open_ms, 10007);
	const api = searchEvent(
		{ q: 'games' },
		{ surface: 'probe', status: 'error', duration: 10007, count: 0 }
	);
	assert.equal(api.properties.browser_stall, undefined);
	assert.equal(probe.properties.index_ms, 90);
	assert.equal(probe.properties.cache, 'miss');
	const bad = normalizeTiming({
		...data,
		duration: 331,
		phases: { index_state: 'secret', search_ms: Infinity, ttfb_ms: '1300', index_ms: 60001 }
	});
	assert.equal(bad.properties.browser_stall, false);
	for (const key of ['index_state', 'search_ms', 'ttfb_ms', 'index_ms'])
		assert.ok(!(key in bad.properties));
	assert.deepEqual(
		probeTimings(new Headers({ 'X-Search-Index': 'restored', 'Server-Timing': 'index;dur=85' })),
		{ index_state: 'restored', index_ms: 85 }
	);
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

test('monitor counts actual cold instances independently of order and cache hit rate', () => {
	const warm = { ms: 99, index_state: 'reused', cache: 'miss' };
	const hit = { ms: 55, index_state: 'unused', cache: 'hit' };
	const unobserved = engineCoverage([warm, hit]);
	assert.equal(unobserved.cold.n, 0);
	assert.equal(unobserved.cold_coverage, 'unobserved');
	assert.equal(unobserved.cold.p95, undefined);
	const sampled = engineCoverage([
		hit,
		warm,
		{ done: 500, index_state: 'restored' },
		{ ms: 750, index_state: 'built', cache: 'bypass' },
		{ ms: 80 }
	]);
	assert.equal(sampled.cold_coverage, 'sampled');
	assert.deepEqual(sampled.cold, { n: 2, p50: 500, p95: 750, max: 750 });
	assert.equal(sampled.warm.p95, 99);
	assert.equal(sampled.cached.p95, 55);
	assert.equal(sampled.unknown.n, 1);
	const headers = new Headers({ 'x-search-source': 'projection', 'x-search-index': 'restored' });
	const event = searchEvent(
		{ q: 'shorter' },
		{ surface: 'probe', status: 'ok', duration: 215, count: 1, phases: probeTimings(headers) }
	);
	assert.equal(event.properties.engine_state, 'cold');
	assert.equal(event.properties.catalog_source, 'projection');
	const spoofed = normalizeTiming({
		name: 'other',
		surface: 'dialog',
		status: 'ok',
		count: 1,
		duration: 55,
		phases: { engine_state: 'cold', cold_coverage: 'sampled', catalog_source: 'secret' }
	});
	assert.equal(spoofed.properties.engine_state, 'unknown');
	assert.ok(!('cold_coverage' in spoofed.properties));
	assert.ok(!('catalog_source' in spoofed.properties));
});

test('first byte spans exclude prior fetches and only pass bounded timings', async () => {
	const { networkPhases } = await import('../src/lib/search-timing.ts');
	const e = {
		name: 'https://swyx.io/api/search?q=secret',
		initiatorType: 'fetch',
		startTime: 12,
		requestStart: 50,
		responseStart: 181,
		domainLookupStart: 12,
		domainLookupEnd: 14,
		connectStart: 14,
		secureConnectionStart: 16,
		connectEnd: 46,
		serverTiming: [
			{ name: 'generation', duration: 12 },
			{ name: 'worker', duration: 98 },
			{ name: 'private', duration: 5 }
		]
	};
	assert.deepEqual(networkPhases(e, 30, 190), {});
	assert.deepEqual(networkPhases(undefined, 10, 190), {});
	const phases = networkPhases(e, 10, 190);
	assert.deepEqual(phases, {
		pre_request_ms: 38,
		dns_ms: 2,
		connect_ms: 32,
		tls_ms: 30,
		request_wait_ms: 131,
		headers_delay_ms: 9,
		worker_ms: 98,
		generation_ms: 12
	});
	const { properties } = normalizeTiming({
		surface: 'dialog',
		status: 'ok',
		name: 'other',
		duration: 192,
		count: 1,
		phases: { ...phases, tls_ms: 1e6 }
	});
	assert.equal(properties.worker_ms, 98);
	assert.equal(properties.tls_ms, undefined);
	assert.deepEqual(
		probeTimings(new Headers({ 'Server-Timing': 'generation;dur=0, worker;dur=120' })),
		{ generation_ms: 0, worker_ms: 120 }
	);
});

test('a redirect promotes its article without changing other matches or overriding filters', () => {
	const items = [
		{ slug: 'learn-in-public', title: 'Learn in Public', content: 'One essay.' },
		{ slug: 'lipstick', title: 'Lipstick', content: 'Two.' }
	];
	const c = createSearchIndex(projectSearchCatalog(items), items);
	const find = (q, alias) => searchCatalog(c, parse({ q }), null, alias).results.map((r) => r.url);
	assert.deepEqual(find('lip', '/learn-in-public'), ['/learn-in-public', '/lipstick']);
	for (const q of [
		'lip -type:article',
		'lip type:talk',
		'lip tag:unrelated',
		'"lip"',
		'lip -public'
	])
		assert.deepEqual(find(q, '/learn-in-public'), find(q), q);
});

test('release reports compare matching queries, positions, surfaces and cache states only', () => {
	const cold = {
		name: 'a',
		position: 1,
		round: 0,
		ms: 900,
		status: 'ok',
		cache: 'miss',
		index_state: 'restored'
	};
	const warm = { ...cold, round: 1, index_state: 'reused', ms: 80 };
	const rows = [cold, warm];
	const report = { ...releaseSummary(rows), rows };
	const comparison = releaseSummary([{ ...cold, ms: 950 }, warm], report);
	assert.equal(comparison.comparable, true);
	assert.equal(Object.values(comparison.changes)[0].p50_ms, 50);
	assert.equal(releaseSummary([warm, warm], report).comparable, false);
	assert.equal(releaseSummary([warm, cold], report).comparable, false);
	assert.equal(releaseSummary([cold, { ...warm, cache: 'hit' }], report).comparable, false);
	assert.equal(releaseSummary([{ ...cold, status: 'error' }, warm], report).comparable, false);
	assert.equal(releaseSummary([{ ...cold, name: 'b' }, warm], report).comparable, false);
	assert.throws(() => releaseOptions(['--compare']));
	assert.throws(() => releaseOptions(['--release', '--posthog']));
	assert.equal(releaseOptions([]).release, false);
});

test('nested Worker and lookup phases preserve observed zero and omit unknown timing keys', () => {
	const headers = new Headers({
		'Server-Timing':
			'generation;dur=0, worker;dur=450.13, lookup;dur=30.5, serialize;dur=2, query;dur=77'
	});
	const row = { ttfb_ms: 1150, ...probeTimings(headers) };
	addResidual(row);
	assert.deepEqual(row, {
		ttfb_ms: 1150,
		worker_ms: 450.13,
		generation_ms: 0,
		lookup_ms: 30.5,
		serialize_ms: 2,
		unattributed_ms: 700
	});
	const absent = { ttfb_ms: 18 };
	addResidual(absent);
	assert.deepEqual(absent, { ttfb_ms: 18 });
});
