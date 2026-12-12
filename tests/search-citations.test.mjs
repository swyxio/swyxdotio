import assert from 'node:assert/strict';
import test from 'node:test';
import { citeAnswer } from '../src/lib/search-citations.ts';
import { createAnswerFilter } from '../src/lib/server/search-answer.js';

const sources = [
	{ id: 1, title: 'Essay', section: 'One', url: '/essay#one', preview: 'First example' },
	{ id: 2, title: 'Essay', section: 'Two', url: '/essay#two', preview: 'Second section' },
	{ id: 3, title: 'Essay', section: 'One', url: '/essay#one', preview: 'Another example' }
];

test('citations are numbered in evidence order and consolidate matching destinations only', () => {
	const { parts, citations } = citeAnswer('First [2]. Then [3, 1] [2]. Again [1].', sources);
	assert.deepEqual(
		parts[0].children.filter((p) => typeof p !== 'string').map((p) => p.number),
		[2, 1, 2, 1]
	);
	assert.deepEqual(
		citations.map((c) => c.url),
		['/essay#one', '/essay#two']
	);
	assert.deepEqual(citations[0].previews, ['First example', 'Another example']);
	assert.equal(citations[1].label, 'Essay · Two');
});

test('only real source IDs survive grouped markers split across chunks', () => {
	const filter = createAnswerFilter(3);
	const text = ['Example [', '0, 2, ', '2, 99, 3', '] and [99, 8]']
		.map((chunk) => filter.push(chunk))
		.join('');
	assert.equal(text, 'Example [2, 3] and ');
	assert.equal(citeAnswer('Partial [1,', sources).parts[0].children[0], 'Partial [1,');
	assert.deepEqual(citeAnswer('Missing [42].', sources).parts[0].children, ['Missing ', '.']);
	assert.equal(citeAnswer('No evidence.', sources).citations.length, 2);
});

test('Markdown formatting is structural and only catalog citations create links', () => {
	const { parts, citations } = citeAnswer(
		'*   **Learn:** _share_ [2]\n*   `a < b` & [untrusted](javascript:alert(1)) ![x](https://example.org/img) [1]',
		sources
	);
	assert.equal(parts[0].tag, 'ul');
	const [first, second] = parts[0].children;
	assert.equal(first.tag, 'li');
	assert.equal(first.children[0].tag, 'strong');
	assert.equal(first.children[2].tag, 'em');
	assert.equal(second.children[0].tag, 'code');
	assert.equal(second.children[0].children[0], 'a < b');
	assert.doesNotMatch(JSON.stringify(parts), /javascript|example.org|&amp;|\*\*/);
	assert.deepEqual(
		citations.map((c) => c.url),
		['/essay#one', '/essay#two']
	);
	assert.equal(citeAnswer('1. One\n2. Two', sources).parts[0].tag, 'ol');
});

test('partial, out-of-order and absent citations never mutate the evidence list', () => {
	const baseline = citeAnswer('', sources).citations;
	for (const answer of ['Start [', 'Start [2]', 'Start [2]. Then [3,', 'Start [2]. Then [3, 1].']) {
		assert.deepEqual(citeAnswer(answer, sources).citations, baseline);
	}
});
