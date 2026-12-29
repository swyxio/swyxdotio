import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	createSearchIndex,
	projectSearchCatalog,
	searchCatalog,
	parseSearchParams
} from '../src/lib/server/site-search.js';
import { lexicalHits } from '../src/lib/server/search-matching.ts';
import { writeArtifact } from '../src/lib/server/search-snapshot.js';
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

function memoryStore() {
	const values = new Map();
	const reads = [];
	return {
		values,
		reads,
		get: async (k) => {
			reads.push(k);
			return values.get(k) ?? null;
		},
		put: async (k, v) => {
			values.set(k, v);
		}
	};
}

test('full postings survive publication with identical BM25 scores, ordering and live records', async () => {
	const items = [
		original,
		{
			title: 'Constructor 3.0 中文',
			slug: 'constructor',
			content: 'Share a working example. Share it. More teaching.'
		},
		hidden
	];
	const build = () => createSearchIndex(projectSearchCatalog(items), items);
	const store = memoryStore();
	const fresh = build();
	const saved = await fresh.publish(store);
	assert.match(saved.key, /^search-lexical:v2:[a-f0-9]{64}$/);
	assert.doesNotMatch([...store.values.values()].join(''), /PRIVATE SENTINEL|hidden/);
	const next = build();
	store.reads.length = 0;
	await Promise.all([next.prepare(store, undefined, true), next.prepare(store, undefined, true)]);
	assert.equal(store.reads.length, 2);
	assert.equal(next.engineReady, false);
	for (const q of [
		'working',
		'example',
		'work',
		'constructor',
		'share',
		'examlpe',
		'3.0',
		'中文',
		'other learners',
		'nohitwhatsoever'
	]) {
		const scores = (c) => lexicalHits(c, q).map((h) => [h.id, h.score]);
		assert.deepEqual(scores(next), scores(fresh), q);
		const params = parseSearchParams(new URLSearchParams({ q }));
		assert.deepEqual(searchCatalog(next, params), searchCatalog(fresh, params), q);
	}
	assert.equal(next.restored, true);
	assert.equal(next.passages.at(-1).record, next.records.at(-1));
	assert.strictEqual(next.engine, next.engine);
	assert.equal(lexicalHits(next, 'working').length, 2);
});

test('publication binds postings to all ordered visible metadata and bodies, with live fallback', async () => {
	const store = memoryStore();
	const { key } = await index().publish(store);
	const stale = store.values.get(key);
	for (const change of [
		{ title: 'Edited title' },
		{ slug: 'moved' },
		{ tags: ['newtag'] },
		{ content: 'Edited body' },
		{ isPrivate: true }
	]) {
		const article = { ...original, ...change };
		const updated = index(article);
		await updated.prepare({ get: async () => stale, put: async () => {} }, undefined, true);
		assert.deepEqual(search(updated), search(index(article)));
		assert.equal(updated.restored, false);
	}
	await writeArtifact(store, key, '{}');
	for (const read of [
		async () => store.values.get(key),
		async () => null,
		async () => stale.slice(0, -1),
		async () => {
			throw Error('unavailable');
		}
	]) {
		const next = index();
		await next.prepare(
			{ ...store, get: async (k) => (k === key ? read() : store.get(k)) },
			undefined,
			true
		);
		assert.deepEqual(search(next), search(index()));
		assert.equal(next.restored, false);
	}
});

test('a passage-only lookup can upgrade lazily without rereading the passage snapshot', async () => {
	const store = memoryStore();
	await index().publish(store);
	const next = index();
	store.reads.length = 0;
	await next.prepare(store);
	assert.equal(store.reads.length, 1);
	assert.equal(next.engineReady, false);
	await next.prepare(store, undefined, true);
	assert.equal(store.reads.length, 2);
	assert.equal(search(next).results[0].title, original.title);
	assert.equal(next.restored, true);
});

test('direct prefix lookup preserves tied scores before and after an unrelated fuzzy search', async () => {
	const items = [
		'zero',
		'zebra',
		'zone',
		'zip',
		'zap',
		'zoo',
		'zebras',
		'zest',
		'zèbre',
		'zodiac'
	].map((title, i) => ({ title, slug: 'item' + i, content: title + ' example' }));
	const build = () => createSearchIndex(projectSearchCatalog(items), items);
	const reference = build(),
		direct = build(),
		store = memoryStore();
	await reference.publish(store);
	await direct.prepare(store, undefined, true);
	const scores = (catalog, q) => lexicalHits(catalog, q).map(({ id, score }) => [id, score]);
	for (const q of ['z', 'ze', 'zo', 'example', 'zebar', 'z', 'zebr', 'zip', 'zoo', 'zè']) {
		assert.deepEqual(scores(direct, q), scores(reference, q), q);
	}
	assert.equal(direct.restored, true);
});
