import assert from 'node:assert/strict';
import test from 'node:test';
import { parseQuery } from '../src/lib/search-filters.ts';
import { matchTitles } from '../src/lib/search-titles.ts';

const writing = {
	id: 'article:/shorter',
	title: 'Take a hard game, and make it shorter',
	type: 'article',
	url: '/shorter',
	year: '2026',
	date: '2026-02-16',
	tags: ['games'],
	source: 'swyx.io'
};
const talk = { ...writing, type: 'talk', title: 'Shorter talks', id: 'talk:/talk', url: '/talk' };
const titles = [talk, writing];
const urls = (text) => matchTitles(titles, parseQuery(text)).map((r) => r.url);

test('exact slug and title beat prefixes and partial title matches', () => {
	assert.deepEqual(urls('shorter'), ['/shorter', '/talk']);
	assert.deepEqual(urls('shorter type:article '), ['/shorter']);
	assert.deepEqual(urls('hard game shorter'), ['/shorter']);
	assert.deepEqual(urls('take a HARD game, and make it shorter'), ['/shorter']);
	assert.deepEqual(urls('shorter -type:article'), ['/talk']);
});

test('instant matches respect metadata constraints and defer body queries', () => {
	assert.deepEqual(urls('shorter tag:games after:2026-02-15 before:2027 source:swyx.io'), [
		'/shorter',
		'/talk'
	]);
	for (const query of [
		'shorter before:2026',
		'shorter after:2026-02-16',
		'shorter tag:react',
		'shorter year:2018',
		'shorter type:podcast',
		'shorter type:bogus',
		'"shorter"',
		'shorter -body',
		'type:article',
		's'
	]) {
		assert.deepEqual(urls(query), [], query);
	}
});

test('accent-insensitive titles keep their original spelling and canonical URLs', () => {
	const results = matchTitles(
		[{ ...writing, title: 'Café 中文', url: '/coffee' }],
		parseQuery('cafe')
	);
	assert.equal(results[0].title, 'Café 中文');
	assert.equal(results[0].url, '/coffee');
});

test('short queries do not promote mid-word coincidences', () => {
	const titles = [
		{ ...writing, title: 'Maintaining an app' },
		{ ...talk, title: 'An AI engineer' }
	];
	assert.deepEqual(
		matchTitles(titles, parseQuery('ai')).map((r) => r.url),
		['/talk']
	);
});

test('new publication #660 leads a Writing search for either its slug or title', () => {
	const titles = [
		{
			...writing,
			title: 'Games for beginners',
			url: '/games-for-beginners',
			id: 'article:/games-for-beginners'
		},
		{ ...writing, title: 'High Value Games', url: '/games', id: 'article:/games' }
	];
	for (const q of ['games', 'high value games', 'high value', 'value games']) {
		assert.equal(matchTitles(titles, parseQuery(q + ' type:article '))[0].url, '/games');
	}
});

test('pasted paths and punctuation-delimited title words are usable during lookup', () => {
	assert.equal(urls('/shorter')[0], '/shorter');
	const event = { ...talk, title: 'Creating Create-React-App' };
	assert.equal(matchTitles([event], parseQuery('react app type:talk'))[0].url, event.url);
});

test('quick search gives the original article priority over a namesake interview', () => {
	const episode = { ...writing, type: 'podcast', url: 'https://example.org/show' };
	const search = parseQuery(writing.title);
	assert.equal(matchTitles([episode, writing], search)[0].url, writing.url);
});

test('stored titles expire and respect publication, metadata and URL boundaries', async (t) => {
	const { saveArticles, readArticles } = await import('../src/lib/search-articles.ts');
	let stored;
	const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
	Object.defineProperty(globalThis, 'localStorage', {
		configurable: true,
		value: {
			setItem: (_key, value) => {
				stored = value;
			},
			getItem: () => stored
		}
	});
	t.after(() => {
		if (original) Object.defineProperty(globalThis, 'localStorage', original);
		else delete globalThis.localStorage;
	});
	saveArticles(
		[
			{ ...writing, aliases: ['tiny'], snippet: 'hidden' },
			talk,
			{ ...writing, url: '//external.host/path' }
		],
		'v1'
	);
	assert.doesNotMatch(stored, /hidden|external|talk/);
	const items = readArticles('v1');
	assert.equal(items.length, 1);
	assert.equal(matchTitles(items, parseQuery('tiny type:article tag:games'))[0].url, '/shorter');
	assert.deepEqual(matchTitles(items, parseQuery('tiny type:talk')), []);
	assert.deepEqual(readArticles('v2'), []);
	const data = JSON.parse(stored);
	stored = JSON.stringify({ ...data, at: Date.now() - 61000 });
	assert.deepEqual(readArticles(''), []);
	assert.equal(readArticles('v1').length, 1);
	stored = JSON.stringify({ ...data, at: Date.now() - 3_601_000 });
	assert.deepEqual(readArticles('v1'), []);
	data.rows[0][0] = '//attacker.example';
	stored = JSON.stringify(data);
	assert.deepEqual(readArticles('v1'), []);
	stored = 'not JSON';
	assert.deepEqual(readArticles('v1'), []);
});
