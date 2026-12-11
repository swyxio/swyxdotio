import assert from 'node:assert/strict';
import test from 'node:test';
import { parseQuery, formatQuery, completions, setFilter } from '../src/lib/search-filters.ts';

const vocabulary = {
	years: ['2025', '2019'],
	tags: ['react', 'machine learning', 'cafe'],
	sources: ['youtube.com']
};

test('mixed query round-trips through the public search parameters', () => {
	const raw = '🎙️ Type:Podcast react year:2019 tag:"Machine Learning" SOURCE:YouTube.com';
	const parsed = parseQuery(raw, vocabulary);
	assert.equal(parsed.error, '');
	assert.deepEqual(Object.fromEntries(parsed.params), {
		q: '🎙️ react',
		type: 'podcast',
		year: '2019',
		tag: 'machine learning',
		source: 'youtube.com'
	});
	assert.equal(
		parseQuery(formatQuery({ q: parsed.q, ...parsed.filters }), vocabulary).params.toString(),
		parsed.params.toString()
	);
	assert.deepEqual(
		parsed.tokens.map((t) => raw.slice(t.start, t.end)),
		['Type:Podcast', 'year:2019', 'tag:"Machine Learning"', 'SOURCE:YouTube.com']
	);
	assert.equal(parseQuery('tag:café', vocabulary).filters.tag, 'cafe');
});

test('punctuation remains searchable and malformed or duplicate filters are flagged', () => {
	const plain = 'https://swyx.io/type:article foo:bar prototype:talk';
	assert.equal(parseQuery(plain).q, plain);
	for (const bad of [
		'year:',
		'year:20',
		'year:1997',
		'tag:"machine learning',
		'type:fish',
		'source:nope',
		'type:page type:talk',
		'tag:unknown',
		'x'.repeat(121)
	]) {
		assert.ok(parseQuery(bad, vocabulary).error, bad);
	}
	assert.equal(parseQuery('year:2025 tag:react', vocabulary).q, '');
});

test('edits affect only the active filter and completions preserve surrounding words', () => {
	const parsed = parseQuery('one tag:ma two type:page', vocabulary);
	assert.deepEqual(completions(parsed, 10, vocabulary), {
		start: 4,
		end: 10,
		items: ['tag:"machine learning"'],
		isKey: false
	});
	assert.equal(
		setFilter(parsed, 'tag', 'machine learning'),
		'one tag:"machine learning" two type:page'
	);
	assert.equal(setFilter(parsed, 'type', 'all'), 'one tag:ma two');
	assert.equal(completions(parseQuery('one type:page'), 13, vocabulary), undefined);
	assert.equal(completions(parseQuery('type:page ty'), 12, vocabulary), undefined);
});

test('ranked values prefer matching documents, preserving text and dates across links', () => {
	const parsed = parseQuery('react type:podcast year:');
	const menu = completions(parsed, parsed.raw.length, {
		...vocabulary,
		counts: { year: { 2019: 3, 2025: 0 } }
	});
	assert.deepEqual(menu.items, ['year:2019', 'year:2025']);
	assert.deepEqual(menu.counts, [3, 0]);
	const query = parseQuery('"in public" -crypto -type:talk after:2020 before:2026-01-01');
	assert.equal(query.text, 'in public');
	assert.equal(query.params.get('after'), '2020');
	assert.equal(query.params.get('before'), '2026-01-01');
	assert.equal(query.params.get('q'), '"in public" -crypto -type:talk');
	assert.equal(parseQuery('C++ foo"bar"').q, 'C++ foo"bar"');
});
