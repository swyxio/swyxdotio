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
