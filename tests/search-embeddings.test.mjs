import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import {
	reserveEmbeddingBudget,
	MONTHLY_BUDGET_MICROS,
	INPUT_RESERVATION_MICROS,
	quantize,
	cosine,
	validVector,
	semanticMatches
} from '../src/lib/server/search-embeddings.js';
import { createSearchIndex, projectSearchCatalog } from '../src/lib/server/site-search.js';
function database() {
	const db = new DatabaseSync(':memory:');
	db.exec(
		readFileSync(
			new URL('../migrations/read-counters/0006_create_search_embeddings.sql', import.meta.url),
			'utf8'
		)
	);
	return {
		raw: db,
		prepare(sql) {
			let values = [];
			const stmt = {
				bind(...args) {
					values = args;
					return stmt;
				},
				async first() {
					return db.prepare(sql).get(...values) || null;
				},
				async all() {
					return { results: db.prepare(sql).all(...values), success: true };
				}
			};
			return stmt;
		}
	};
}
test('atomic monthly reservations cannot overrun the cap and reset at UTC month boundaries', async () => {
	const db = database(),
		now = new Date('2026-09-30T23:59:59Z');
	db.raw
		.prepare('INSERT INTO search_embedding_budget VALUES(?,?)')
		.run('2026-09', MONTHLY_BUDGET_MICROS - INPUT_RESERVATION_MICROS * 3);
	const accepted = await Promise.all(
		Array.from({ length: 20 }, () => reserveEmbeddingBudget(db, 1, now))
	);
	assert.equal(accepted.filter(Boolean).length, 3);
	assert.equal(
		db.raw
			.prepare('SELECT reserved_micros FROM search_embedding_budget WHERE month=?')
			.get('2026-09').reserved_micros,
		MONTHLY_BUDGET_MICROS
	);
	assert.equal(await reserveEmbeddingBudget(db, 1, new Date('2026-10-01T00:00:00Z')), true);
	assert.equal(await reserveEmbeddingBudget(db, 0, now), false);
	db.raw.close();
});
test('quantized embeddings preserve similarity and reject malformed or zero vectors', () => {
	const v = Array.from({ length: 384 }, (_, i) => Math.sin(i));
	assert(cosine(v, quantize(v)) > 0.99);
	assert(validVector(v));
	assert(!validVector(v.slice(1)));
	assert(!validVector(Array(384).fill(0)));
	assert(!validVector([...v.slice(1), NaN]));
});
test('unavailable provider or vector store retains BM25 without an AI call', async () => {
	const catalog = createSearchIndex(projectSearchCatalog([{ title: 'Example', slug: 'example' }]));
	let calls = 0;
	const AI = {
		async run() {
			calls++;
			throw new Error('offline');
		}
	};
	assert.equal(await semanticMatches(catalog, undefined, 'query'), null);
	assert.equal(
		await semanticMatches(
			catalog,
			{
				env: {
					AI,
					READ_COUNTERS: {
						prepare() {
							throw new Error('offline');
						}
					}
				}
			},
			'query'
		),
		null
	);
	assert.equal(calls, 0);
});

test('capped or failing inference cannot disable BM25 or bypass reservations', async () => {
	const { warmEmbeddings } = await import('../src/lib/server/search-embeddings.js');
	const db = database();
	let calls = 0;
	const vector = Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0));
	const env = {
		READ_COUNTERS: db,
		AI: {
			async run() {
				calls++;
				return { data: [vector] };
			}
		}
	};
	const catalog = createSearchIndex(projectSearchCatalog([{ title: 'Test', slug: 'test' }]));
	// A one-record catalog still includes common destinations. Populate only one
	// vector directly to isolate inference behavior from the backfill.
	const { embeddingKey, embeddingText, EMBEDDING_VERSION } =
		await import('../src/lib/server/search-embeddings.js');
	const passage = catalog.passages.find((p) => p.record.slug === 'test');
	db.raw
		.prepare('INSERT INTO search_embeddings VALUES(?,?,?)')
		.run(embeddingKey(embeddingText(passage)), EMBEDDING_VERSION, JSON.stringify(quantize(vector)));
	const month = new Date().toISOString().slice(0, 7);
	db.raw
		.prepare('INSERT INTO search_embedding_budget VALUES(?,?)')
		.run(month, MONTHLY_BUDGET_MICROS);
	assert.equal(await semanticMatches(catalog, { env }, 'new unseen query'), null);
	assert.equal(calls, 0);
	db.raw.prepare('UPDATE search_embedding_budget SET reserved_micros=0').run();
	env.AI.run = async () => {
		calls++;
		throw new Error('Provider offline');
	};
	assert.equal(await semanticMatches(catalog, { env }, 'another unseen query'), null);
	assert.equal(calls, 1);
	assert.equal(
		db.raw.prepare('SELECT reserved_micros FROM search_embedding_budget').get().reserved_micros,
		INPUT_RESERVATION_MICROS
	);
	db.raw.close();
});

test('compressed vector snapshots preserve vectors, reject invalid models, and avoid cold D1 scans', async () => {
	const {
		encodeVectorSnapshot,
		decodeVectorSnapshot,
		VECTOR_SNAPSHOT_KEY,
		embeddingKey,
		embeddingText,
		preloadSearchVectors,
		semanticMatches: isolatedSemanticMatches
	} = await import('../src/lib/server/search-embeddings.js?cache-isolation');
	const items = [
		{
			title: 'Conference Advice',
			slug: 'advice',
			content: '## Pick a Topic\n\nConference topic selection.'
		}
	];
	const catalog = createSearchIndex(projectSearchCatalog(items), items);
	const passage = catalog.passages.find((p) => p.anchor === 'pick-a-topic');
	const vector = Array.from({ length: 384 }, (_, i) => (i === 0 ? 127 : 0));
	const entries = new Map([[embeddingKey(embeddingText(passage)), vector]]);
	const encoded = encodeVectorSnapshot(entries);
	assert.deepEqual(decodeVectorSnapshot(encoded), entries);
	assert(encoded.length < JSON.stringify([...entries]).length);
	assert.throws(() => decodeVectorSnapshot('broken'));
	const reads = [];
	let scans = 0,
		calls = 0;
	const env = {
		READ_COUNTERS: {
			prepare() {
				scans++;
				throw new Error('D1 should not be scanned for a cached query');
			}
		},
		CONTENT_MANIFEST: {
			async get(key) {
				reads.push(key);
				return key === VECTOR_SNAPSHOT_KEY ? encoded : JSON.stringify(vector);
			}
		},
		AI: {
			async run() {
				calls++;
				throw new Error('Cached query should not use inference');
			}
		}
	};
	preloadSearchVectors(undefined);
	preloadSearchVectors({ env: { ...env, AI: undefined } });
	assert.deepEqual(reads, []);
	preloadSearchVectors({ env });
	assert.deepEqual(reads, [VECTOR_SNAPSHOT_KEY], 'only the public snapshot may start early');
	const matched = await isolatedSemanticMatches(catalog, { env }, 'presentation topics');
	assert.equal(reads.length, 2, 'one shared snapshot read and one query lookup');
	assert.equal(matched[0].id, passage.id);
	assert.equal(scans, 0);
	assert.equal(calls, 0);
	const edited = createSearchIndex(
		projectSearchCatalog([{ ...items[0], content: '## Changed\n\nNew unrelated body.' }]),
		[{ ...items[0], content: '## Changed\n\nNew unrelated body.' }]
	);
	assert.equal(await isolatedSemanticMatches(edited, { env }, 'presentation topics'), null);
	const nextRequest = {
		...env,
		READ_COUNTERS: { ...env.READ_COUNTERS },
		CONTENT_MANIFEST: {
			async get(key) {
				assert.notEqual(
					key,
					VECTOR_SNAPSHOT_KEY,
					'fresh binding wrapper must reuse the isolate cache'
				);
				return JSON.stringify(vector);
			}
		}
	};
	assert.equal(
		(await isolatedSemanticMatches(catalog, { env: nextRequest }, 'presentation topics'))[0].id,
		passage.id
	);
});

test('a short search deadline cannot cut off an assistant sharing the same lookup', async () => {
	const {
		semanticMatches: lookup,
		encodeVectorSnapshot,
		embeddingKey,
		embeddingText,
		VECTOR_SNAPSHOT_KEY
	} = await import('../src/lib/server/search-embeddings.js?independent-deadlines');
	const items = [
		{
			title: 'Asking for help',
			slug: 'help',
			content: 'Ask a teammate after setting a personal time limit.'
		}
	];
	const catalog = createSearchIndex(projectSearchCatalog(items), items);
	const passage = catalog.passages.at(-1);
	const vector = [127, ...Array(383).fill(0)];
	const snapshot = encodeVectorSnapshot(new Map([[embeddingKey(embeddingText(passage)), vector]]));
	const gate = Promise.withResolvers();
	let reads = 0;
	const env = {
		AI: {},
		READ_COUNTERS: {},
		CONTENT_MANIFEST: {
			async get(key) {
				if (key === VECTOR_SNAPSHOT_KEY) return snapshot;
				reads++;
				return gate.promise;
			}
		}
	};
	const short = lookup(catalog, { env }, 'stuck', 5);
	const answer = lookup(catalog, { env }, 'stuck', 500);
	assert.equal(await short, null);
	gate.resolve(JSON.stringify(vector));
	assert.equal((await answer)[0].id, passage.id);
	assert.equal(reads, 1);
});

test('late embeddings survive slow or failed KV persistence and avoid repeat charges', async () => {
	const {
		semanticMatches: lookup,
		encodeVectorSnapshot,
		embeddingKey,
		embeddingText,
		VECTOR_SNAPSHOT_KEY
	} = await import('../src/lib/server/search-embeddings.js?late-completion');
	const db = database();
	const catalog = createSearchIndex(
		projectSearchCatalog([{ title: 'Practice', slug: 'practice' }])
	);
	const passage = catalog.passages[0];
	const vector = [127, ...Array(383).fill(0)];
	const snapshot = encodeVectorSnapshot(new Map([[embeddingKey(embeddingText(passage)), vector]]));
	const inference = Promise.withResolvers(),
		write = Promise.withResolvers();
	const jobs = [];
	let reads = 0,
		calls = 0,
		writes = 0;
	const platform = {
		context: {
			waitUntil(job) {
				jobs.push(job);
			}
		},
		env: {
			READ_COUNTERS: db,
			AI: {
				async run() {
					calls++;
					return inference.promise;
				}
			},
			CONTENT_MANIFEST: {
				async get(key) {
					if (key === VECTOR_SNAPSHOT_KEY) return snapshot;
					assert.match(key, /^search-query:[a-f0-9]{64}$/);
					reads++;
					return 'malformed';
				},
				async put(key, value) {
					writes++;
					assert.deepEqual(JSON.parse(value), vector);
					return write.promise;
				}
			}
		}
	};
	assert.equal(await lookup(catalog, platform, 'public practice', 5), null);
	assert.equal(calls, 1);
	inference.resolve({ data: [vector] });
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(writes, 1);
	assert.equal((await lookup(catalog, platform, 'public practice', 100))?.[0].id, passage.id);
	write.reject(Error('KV unavailable'));
	await Promise.all(jobs);
	assert.equal((await lookup(catalog, platform, 'public practice'))[0].id, passage.id);
	assert.deepEqual({ reads, calls, writes }, { reads: 1, calls: 1, writes: 1 });
	assert.equal(
		db.raw.prepare('SELECT reserved_micros FROM search_embedding_budget').get().reserved_micros,
		INPUT_RESERVATION_MICROS
	);
	db.raw.close();
});

test('completed vectors expire, the query cache is bounded and failed lookups can retry', async (t) => {
	const {
		semanticMatches: lookup,
		encodeVectorSnapshot,
		embeddingKey,
		embeddingText,
		VECTOR_SNAPSHOT_KEY
	} = await import('../src/lib/server/search-embeddings.js?query-expiration');
	t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
	const catalog = createSearchIndex(
		projectSearchCatalog([{ title: 'Practice', slug: 'practice' }])
	);
	const passage = catalog.passages[0];
	const vector = [127, ...Array(383).fill(0)];
	const snapshot = encodeVectorSnapshot(new Map([[embeddingKey(embeddingText(passage)), vector]]));
	let reads = 0;
	const env = {
		AI: {},
		READ_COUNTERS: {},
		CONTENT_MANIFEST: {
			async get(key) {
				if (key === VECTOR_SNAPSHOT_KEY) return snapshot;
				if (++reads === 1) throw Error('Transient failure');
				return JSON.stringify(vector);
			}
		}
	};
	const find = (q) => lookup(catalog, { env }, q);
	assert.equal(await find('first'), null);
	assert.equal((await find('first'))[0].id, passage.id);
	await find('first');
	assert.equal(reads, 2);
	t.mock.timers.tick(5 * 60_000);
	await find('first');
	assert.equal(reads, 3);
	for (let i = 0; i < 128; i++) await find('other ' + i);
	await find('first');
	assert.equal(reads, 132);
});
