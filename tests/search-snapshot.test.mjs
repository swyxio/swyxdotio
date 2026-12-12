import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	createSearchIndex,
	projectSearchCatalog,
	searchCatalog,
	parseSearchParams
} from '../src/lib/server/site-search.js';
const original = {
	title: 'Example',
	slug: 'example',
	content: '## Practice\n\nShare a working example with other learners.'
};
const hidden = { title: 'Hidden', slug: 'hidden', isPrivate: true, content: 'PRIVATE SENTINEL' };
function index(article = original) {
	const items = [article, hidden];
	return createSearchIndex(projectSearchCatalog(items), items);
}
const search = (catalog) =>
	searchCatalog(catalog, parseSearchParams(new URLSearchParams({ q: 'working' })));
test('prebuilt passages round-trip with current record identity and a single concurrent read', async () => {
	let raw,
		reads = 0,
		writes = 0;
	const store = {
		get: async () => {
			reads++;
			return raw;
		},
		put: async (key, value) => {
			writes++;
			raw = value;
			assert.match(key, /^search-passages:v1:[a-f0-9]{64}$/);
		}
	};
	const cold = index();
	await Promise.all([cold.prepare(store), cold.prepare(store)]);
	assert.equal(reads, 1);
	assert.doesNotMatch(raw, /PRIVATE SENTINEL|hidden/);
	const restored = index({ ...original, title: 'Revised title' });
	await restored.prepare(store);
	assert.equal(writes, 1);
	assert.equal(search(restored).results[0].title, 'Revised title');
	assert.equal(restored.passages.at(-1).record, restored.records.at(-1));
	assert.deepEqual(search(restored), search(index({ ...original, title: 'Revised title' })));
});
test('changed, hidden, mismatched and damaged bodies cannot serve cached passages', async () => {
	let stale;
	await index().prepare({
		get: async () => null,
		put: async (_, raw) => {
			stale = raw;
		}
	});
	for (const get of [
		async () => stale,
		async () => 'broken',
		async () => {
			throw Error('offline');
		}
	]) {
		for (const item of [
			{ ...original, content: 'A completely different article.' },
			{ ...original, isPrivate: true }
		]) {
			const changed = index(item);
			const pending = [];
			await changed.prepare(
				{
					get,
					put: async () => {
						throw Error('read only');
					}
				},
				{ waitUntil: (p) => pending.push(p) }
			);
			await Promise.all(pending);
			assert.equal(search(changed).total, 0);
			assert.ok(!changed.passages.some((p) => p.text.includes('working example')));
		}
	}
});
