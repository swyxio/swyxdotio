import { createIdeasSearchSnippet } from '../src/lib/ideas-search-snippet.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseQuery } from '../src/lib/search-filters.ts';
import { matchTitles } from '../src/lib/search-titles.ts';
import { readerGroup, verifiedGroup } from '../src/lib/search-cases.js';
import { normalizeLookup } from '../src/lib/search-metrics.js';
import {
	createSearchIndex,
	projectSearchCatalog,
	parseSearchParams,
	searchCatalog
} from '../src/lib/server/site-search.js';
import { resultKey } from '../src/lib/server/search-cache.js';
const data = [
	{
		slug: 'previous',
		title: 'GPT-6.2 Astra',
		date: '2026-08-30',
		category: 'tech',
		content: 'Astra Astra Astra and Astra.'
	},
	{
		slug: 'current',
		title: 'GPT-6.3 Astra',
		date: '2026-08-29',
		category: 'tech',
		content: 'Compare Astra version 6.3.'
	},
	{ slug: 'patch', title: 'Astra 6.30', date: '2026-08-28', category: 'tech' },
	{ slug: 'numbers', title: 'Astra 6 steps and 3 tips', date: '2026-08-21', category: 'tech' },
	{
		slug: 'body',
		title: 'Field notes',
		date: '2025-08-06',
		category: 'tech',
		content: '## Notes\n\nThe runtime is Astra version 6.3 running on Node.js 22.6.4.'
	},
	{
		slug: 'languages',
		title: 'C++ and C#',
		tags: ['compilers'],
		date: '2024-04-11',
		category: 'tech'
	},
	{ slug: 'easier', title: 'C language', date: '2024-10-24', category: 'tech' }
];
const records = projectSearchCatalog(data).filter((r) => r.type === 'article');
const catalog = createSearchIndex(records, data);
const params = (q, extra = {}) => parseSearchParams(new URLSearchParams({ q, ...extra }));
const run = (q, extra = {}) => searchCatalog(catalog, params(q, extra));
const local = (q) => matchTitles(records, parseQuery(q)).map((r) => r.url);

test('versions bind to the article across local lookup, full text and hybrid retrieval', () => {
	for (const q of ['6.3 astra', 'v6.3 astra', 'astra 6.3', 'gpt-6.3', '6.3']) {
		assert.deepEqual(local(q), ['/current'], q);
		const p = params(q);
		const full = searchCatalog(catalog, p);
		assert.equal(full.results[0].id, 'article:/current', q);
		assert(!full.results.some((r) => ['/previous', '/patch', '/numbers'].includes(r.url)), q);
		const semantic = catalog.passages.map((p) => ({ id: p.id, score: 0.9 }));
		assert.deepEqual(
			searchCatalog(catalog, p, semantic)
				.results.map((x) => x.id)
				.sort(),
			full.results.map((x) => x.id).sort(),
			q
		);
	}
	assert.equal(
		run('6.3 astra')
			.results.find((r) => r.id === 'article:/body')
			.snippetParts.some((p) => p.matched && p.text === '6.3'),
		true
	);
	assert.equal(run('6.4 astra').total, 0);
	assert.equal(run('22.6.4 node.js').results[0].id, 'article:/body');
	assert.deepEqual(local('6.3 type:talk'), []);
	assert.deepEqual(local('6.3 -astra'), []);
	assert.deepEqual(local('6.3  after:2026'), []);
});
test('technical symbols stay significant across title and body search', () => {
	for (const term of ['c++', 'C#']) {
		assert.deepEqual(local(term), ['/languages']);
		assert.deepEqual(
			run(term).results.map((r) => r.url),
			['/languages']
		);
	}
	assert.equal(local('...').length, 0);
	const excerpt = createIdeasSearchSnippet('6.30 vs 6.3.1, then GPT-6.3. Also v6.3.', '6.3');
	assert.deepEqual(
		excerpt.filter((p) => p.matched).map((p) => p.text),
		['6.3', 'v6.3']
	);
	assert.deepEqual(local('ReAct'), []);
});
test('date order is explicit, deterministic, and happens before slicing the shared results', () => {
	const dated = [...data].sort((a, b) => b.date.localeCompare(a.date)).map((r) => r.slug);
	for (const [sort, slugs] of [
		['newest', dated],
		['oldest', [...dated].reverse()]
	]) {
		const hit = run('', { sort, type: 'article' });
		assert.deepEqual(
			hit.results.map((r) => r.slug),
			slugs
		);
		assert.deepEqual(
			run('', { sort, type: 'article', page: '2', limit: '2' }).results.map((r) => r.slug),
			slugs.slice(2, 4)
		);
		assert.equal(run('astra', { sort }).total, run('astra').total);
		assert.deepEqual(run('astra', { sort }).counts, run('astra').counts);
		assert.equal(resultKey(params('svelte', { sort }), 'g', 'v'), undefined);
	}
	assert.throws(() => params('svelte', { sort: 'random' }));
	assert.throws(() => parseSearchParams(new URLSearchParams('sort=oldest&sort=newest')));
	assert.equal(params('svelte').sort, 'relevance');
});
test('popularity discovers public article and topic groups outside the probes without recording a reader string', async () => {
	const fixed = { kind: 'lookup', surface: 'dialog' };
	const entry = {
		...records.find((x) => x.url === '/body'),
		title: 'Versioned Writing',
		url: '/versioned-writing',
		tags: ['compilers']
	};
	const publicItems = [entry];
	const read = async () => publicItems;
	for (const q of ['Versioned Writing', 'versioned-writing', 'versioned writing']) {
		assert.equal(readerGroup({ q }, publicItems), 'writing:versioned-writing');
	}
	for (const q of [
		'versioned',
		'not for analytics',
		'person@example.test',
		'versioned writing -private'
	])
		assert.equal(readerGroup({ q }, publicItems), 'other');
	assert.equal(readerGroup({ q: 'compilers' }, publicItems), 'topic:compilers');
	assert.equal(readerGroup({ q: 'compilers', year: '2026' }, publicItems), 'other');
	assert.equal(verifiedGroup('writing:private', publicItems), 'other');
	for (const name of ['writing:versioned-writing', 'topic:compilers', 'shorter type:article']) {
		const lookup = await normalizeLookup(
			{ ...fixed, name, ip: 'secret', rawQuery: 'secret' },
			read
		);
		assert.equal(lookup.properties.query_group, name);
		assert.equal(lookup.properties.$process_person_profile, false);
		assert.equal(lookup.event, 'site_search_lookup');
		assert(!JSON.stringify(lookup).includes('secret'));
	}
	const unsafe = await normalizeLookup({ ...fixed, name: 'writing:secret-words' }, read);
	assert.equal(unsafe.properties.query_group, 'other');
	assert(!JSON.stringify(unsafe).includes('secret'));
	assert.equal(
		await normalizeLookup({ ...fixed, name: 'shorter', surface: 'probe' }, read),
		undefined
	);
});

test('a syndicated version title opens local writing unless a reader chooses talks', () => {
	const items = [
		{
			category: 'talk',
			title: 'Software 3.0 live',
			instances: [{ video: 'https://example.org/vod' }],
			date: '2026-01-01'
		},
		{
			slug: 'landscape',
			title: 'Software 3.0 and the landscape',
			content: '## Transcript\n\nSoftware 3.0',
			date: '2025-01-01'
		}
	];
	const projection = projectSearchCatalog(items);
	const index = createSearchIndex(projection, items);
	for (const [q, url] of [
		['3.0 software', '/landscape'],
		['software 3.0', '/landscape'],
		['3.0 software type:talk', 'https://example.org/vod']
	]) {
		assert.equal(matchTitles(projection, parseQuery(q))[0]?.url, url);
		assert.equal(searchCatalog(index, params(q)).results[0]?.url, url);
	}
});
