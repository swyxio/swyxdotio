import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'vite';

// Exercise the real Worker publication and loader, including bundled talks and redirects.
test('publication skips Markdown, reuses immutable vectors and falls back across KV propagation', async (t) => {
	const vite = await createServer({
		server: { middlewareMode: true, watch: null },
		optimizeDeps: { noDiscovery: true, include: [] },
		appType: 'custom',
		logLevel: 'error'
	});
	t.after(() => vite.close());
	const load = (name) => vite.ssrLoadModule('/src/lib/' + name + '.js');
	const { publishSearchIndex, projectionKey } = await load('server/search-publish');
	const { loadSearchCatalog, loadSearchTitles } = await load('server/search-loader');
	const { readProjection } = await load('server/search-snapshot');
	const { encodeContentManifest, CONTENT_MANIFEST_KEY } = await load('content-manifest');
	const {
		semanticMatches,
		encodeVectorSnapshot,
		embeddingKey,
		embeddingText,
		VECTOR_SNAPSHOT_KEY,
		preloadSearchVectors,
		warmEmbeddings
	} = await load('server/search-embeddings');
	const { parseSearchParams, searchCatalog } = await load('server/site-search');
	const query = parseSearchParams(new URLSearchParams({ q: 'zebracorn' }));
	const values = new Map(),
		reads = [];
	const store = {
		async get(key) {
			reads.push(key);
			return values.get(key) ?? null;
		},
		async put(key, value) {
			values.set(key, value);
		}
	};
	const platform = {
		env: { CONTENT_MANIFEST: store, READ_COUNTERS: {}, AI: {} },
		context: { waitUntil() {} }
	};
	const posts = [
		{
			slug: 'sample',
			title: 'Zebracorn',
			date: new Date(),
			content: '## Example\n\nA zebracorn appears.'
		},
		{
			slug: 'hidden',
			title: 'SECRET TITLE',
			isPrivate: true,
			date: new Date(),
			content: 'SECRET BODY'
		}
	];
	let now = Date.now();
	t.mock.method(Date, 'now', () => now);
	const generation = () => new Date(now).toISOString();
	const lookup = () => loadSearchCatalog(fetch, platform, query.terms, generation());
	// The marker changed but the old Markdown manifest is still here.
	values.set(
		CONTENT_MANIFEST_KEY,
		encodeContentManifest(posts, new Date(now - 1000).toISOString())
	);
	assert.equal(await loadSearchTitles(fetch, platform, generation()), undefined);
	values.delete(CONTENT_MANIFEST_KEY);
	reads.length = 0;
	const initial = await publishSearchIndex(posts, store, generation());
	assert.equal(initial.packed, false);
	assert.doesNotMatch([...values.values()].join(''), /SECRET/);
	const old = await lookup();
	assert.equal(await loadSearchTitles(fetch, platform, generation()), old.records);
	// Generate distinguishable vectors so a row moving to another ID is observable.
	const v = (axis) => Array.from({ length: 384 }, (_, i) => (i === axis ? -127 : 0));
	const entries = new Map(
		old.passages.map((p) => [embeddingKey(embeddingText(p)), v(p.anchor === 'example' ? 1 : 2)])
	);
	values.set(VECTOR_SNAPSHOT_KEY, encodeVectorSnapshot(entries));
	values.set(
		'search-query:' +
			embeddingKey('Represent this sentence for searching relevant passages: zebracorn'),
		JSON.stringify(v(1))
	);
	now += 1000;
	const published = await publishSearchIndex(posts, store, generation());
	assert.equal(published.packed, true);
	const key = projectionKey(generation());
	const manifest = values.get(key);
	assert.ok(manifest);
	assert.doesNotMatch(manifest, /A zebracorn appears|SECRET/);
	reads.length = 0;
	const [db, parallel] = await Promise.all([lookup(), lookup()]);
	assert.equal(db, parallel);
	assert.equal(db.projection.key, published.key);
	assert.equal(db.engineReady, false);
	assert.equal(searchCatalog(db, query).results[0].url, '/sample');
	assert.equal(db.restored, true);
	preloadSearchVectors(platform, db);
	const matches = await semanticMatches(db, platform, query.q);
	assert.equal(matches.length, 1);
	assert.equal(db.passages[Number(matches[0].id)].anchor, 'example');
	assert.deepEqual(
		reads.filter((k) => k === key),
		[key]
	);
	assert.ok(!reads.includes(CONTENT_MANIFEST_KEY) && !reads.includes(VECTOR_SNAPSHOT_KEY));
	const matrix = reads.find((k) => k.startsWith('search-matrix:'));
	assert.ok(matrix);
	now += 61000;
	// Use the same generation despite a later request.
	reads.length = 0;
	const reused = await loadSearchCatalog(
		fetch,
		platform,
		query.terms,
		new Date(now - 61000).toISOString()
	);
	assert.equal(db, reused);
	assert.deepEqual(await semanticMatches(reused, platform, query.q), matches);
	assert.equal((await warmEmbeddings(reused, platform.env)).remaining, 0);
	assert.deepEqual(reads, []);
	// Withdrawing an article can replicate in either order. No body
	// or vector lookup is allowed until Ask sees a matching publication.
	const { parseQuery } = await vite.ssrLoadModule('/src/lib/search-filters.ts');
	const { CONTENT_CACHE_GENERATION_KEY } = await load('content-manifest');
	let sourceChecks = 0;
	const source = async () => {
		sourceChecks++;
		return Response.json([
			{
				title: 'Zebracorn',
				user: { login: 'swyxio' },
				created_at: generation(),
				body: '---\nslug: sample\n---\n' + posts[0].content
			}
		]);
	};
	const ask = () => loadSearchCatalog(source, platform, parseQuery('zebracorn'));
	const earlier = new Date(now - 61000).toISOString();
	const withdrawn = encodeContentManifest([{ ...posts[0], isPrivate: true }], generation());
	values.set(CONTENT_MANIFEST_KEY, withdrawn);
	await assert.rejects(ask, /not synchronized/);
	values.set(CONTENT_CACHE_GENERATION_KEY, earlier);
	assert.ok(!(await ask()).records.some((r) => r.url === '/sample'));
	await publishSearchIndex([{ ...posts[0], isPrivate: true }], store, generation());
	reads.length = 0;
	values.set(CONTENT_CACHE_GENERATION_KEY, generation());
	values.set(CONTENT_MANIFEST_KEY, encodeContentManifest(posts, earlier));
	assert.ok(!(await ask()).records.some((r) => r.url === '/sample'));
	assert.equal(sourceChecks, 2);
	assert.deepEqual(
		new Set(reads),
		new Set([CONTENT_MANIFEST_KEY, CONTENT_CACHE_GENERATION_KEY, projectionKey(generation())])
	);
	values.set(CONTENT_MANIFEST_KEY, withdrawn);
	assert.ok(!(await ask()).records.some((r) => r.url === '/sample'));
	values.set(CONTENT_MANIFEST_KEY, encodeContentManifest(posts, generation()));
	assert.ok((await ask()).records.some((r) => r.url === '/sample'));
	assert.equal(sourceChecks, 2);
	// Wrong generation, wrong digest, missing dependencies and corrupted matrix.
	const next = projectionKey(generation());
	values.set(next, manifest);
	assert.equal(await readProjection(store, next), undefined);
	values.set(CONTENT_MANIFEST_KEY, encodeContentManifest(posts, generation()));
	const fallback = await lookup();
	assert.equal(fallback.projection, undefined);
	assert.equal(searchCatalog(fallback, query).results[0].url, '/sample');
	now += 1000;
	await publishSearchIndex(posts, store, generation());
	values.set(matrix, values.get(matrix).slice(0, -4));
	const damaged = await lookup();
	assert.deepEqual(await semanticMatches(damaged, platform, query.q), matches);
	assert.ok(reads.includes(VECTOR_SNAPSHOT_KEY));
	await warmEmbeddings(damaged, platform.env);
	reads.length = 0;
	assert.deepEqual(await semanticMatches(damaged, platform, query.q), matches);
	assert.deepEqual(reads, []);
	now += 1000;
	await publishSearchIndex(posts, store, generation());
	values.set(CONTENT_MANIFEST_KEY, encodeContentManifest(posts, generation()));
	values.delete(published.body);
	const missed = await lookup();
	assert.equal(missed.projection, undefined);
	assert.equal(searchCatalog(missed, query).results[0].url, '/sample');
	now += 1000;
	const hidden = [{ ...posts[0], isPrivate: true }];
	await publishSearchIndex(hidden, store, generation());
	const removed = await lookup();
	assert.notEqual(removed.projection.key, published.key);
	assert.equal(searchCatalog(removed, query).total, 0);
	assert.ok(!removed.passages.some((p) => p.record.url === '/sample'));
});
