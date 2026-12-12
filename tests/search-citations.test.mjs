import assert from 'node:assert/strict';
import test from 'node:test';
import { citeAnswer } from '../src/lib/search-citations.ts';
import { createAnswerFilter } from '../src/lib/server/search-answer.js';

const sources = [
	{ id: 1, title: 'Essay', section: 'One', url: '/essay#one', preview: 'First example' },
	{ id: 2, title: 'Essay', section: 'Two', url: '/essay#two', preview: 'Second section' },
	{ id: 3, title: 'Essay', section: 'One', url: '/essay#one', preview: 'Another example' }
];

test('citations are numbered in reading order and consolidate matching destinations only', () => {
	const { parts, citations } = citeAnswer('First [2]. Then [3, 1] [2]. Again [1].', sources);
	assert.deepEqual(
		parts.filter((p) => typeof p !== 'string').map((p) => p.number),
		[1, 2, 1, 2]
	);
	assert.deepEqual(
		citations.map((c) => c.url),
		['/essay#two', '/essay#one']
	);
	assert.deepEqual(citations[1].previews, ['Another example', 'First example']);
	assert.equal(citations[0].label, 'Essay · Two');
});

test('only real source IDs survive grouped markers split across chunks', () => {
	const filter = createAnswerFilter(3);
	const text = ['Example [', '0, 2, ', '2, 99, 3', '] and [99, 8]']
		.map((chunk) => filter.push(chunk))
		.join('');
	assert.equal(text, 'Example [2, 3] and ');
	assert.equal(citeAnswer('Partial [1,', sources).parts[0], 'Partial [1,');
	assert.deepEqual(citeAnswer('Missing [42].', sources).parts, ['Missing ', '.']);
	assert.equal(citeAnswer('No evidence.', sources).citations.length, 2);
});
