import { reserveAiBudget, MONTHLY_BUDGET_MICROS, AI_GATEWAY_ID } from './ai-budget.js';
import { readArtifact, writeArtifact } from './search-snapshot.js';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync, strToU8, strFromU8 } from 'fflate';

export const SEARCH_DEADLINES_MS = { typeahead: 900, assistant: 5000 };
export const EMBEDDING_MODEL = '@cf/baai/bge-small-en-v1.5';
export const EMBEDDING_VERSION = 'bge-small-cls-v1';
export { MONTHLY_BUDGET_MICROS };
// 512 tokens × $0.0202 / million = $0.0000103424. Reserve $0.000020
// per input, including failures/timeouts. Never refund ambiguous provider work.
export const INPUT_RESERVATION_MICROS = 20;
/** @typedef {ReturnType<import('./site-search.js').createSearchIndex>} Catalog */
/** @typedef {NonNullable<App.Platform['env']>} Environment */
/** @param {string} text */
export const embeddingKey = (text) =>
	createHash('sha256').update(`${EMBEDDING_VERSION}\n${text}`).digest('hex');
/** @param {Catalog['passages'][number]} passage */
export const embeddingText = (passage) =>
	`${passage.record.title}\n${passage.heading}\n${passage.text}`.slice(0, 2000);
// Passage objects belong to one immutable catalog. Edited text gets a new object.
/** @type {WeakMap<Catalog['passages'][number],string>} */
const passageKeys = new WeakMap();
/** @param {Catalog['passages'][number]} passage */
function passageKey(passage) {
	let key = passageKeys.get(passage);
	if (!key) {
		key = embeddingKey(embeddingText(passage));
		passageKeys.set(passage, key);
	}
	return key;
}
/** @param {unknown} vector @returns {vector is number[]} */
export function validVector(vector) {
	return (
		Array.isArray(vector) &&
		vector.length === 384 &&
		vector.every((n) => typeof n === 'number' && Number.isFinite(n)) &&
		vector.some((n) => n !== 0)
	);
}
/** @param {number[]} vector */
export function quantize(vector) {
	const norm = Math.hypot(...vector);
	return vector.map((n) => Math.round((n / norm) * 127));
}
/** @param {number[]} a @param {number[]|Int8Array} b */
export function cosine(a, b) {
	let dot = 0,
		aa = 0,
		bb = 0;
	for (let i = 0; i < a.length; i++) {
		dot += a[i] * b[i];
		aa += a[i] * a[i];
		bb += b[i] * b[i];
	}
	return dot / Math.sqrt(aa * bb);
}
/** Atomic across isolates: the only gate before every search embedding call.
 * @param {D1Database} db @param {number} count @param {Date} [now]
 */
export async function reserveEmbeddingBudget(db, count, now = new Date()) {
	return reserveAiBudget(db, count * INPUT_RESERVATION_MICROS, 'embeddings', now);
}
/** @param {Environment} env @param {string[]} texts @returns {Promise<number[][]|null>} */
async function embed(env, texts) {
	if (
		!env.AI ||
		!env.READ_COUNTERS ||
		!(await reserveEmbeddingBudget(env.READ_COUNTERS, texts.length))
	)
		return null;
	const response = /** @type {{data?:unknown[]}} */ (
		await env.AI.run(
			EMBEDDING_MODEL,
			{ text: texts, pooling: 'cls' },
			{ gateway: { id: AI_GATEWAY_ID } }
		)
	);
	if (response.data?.length !== texts.length || !response.data.every(validVector))
		throw new Error('Invalid search embedding response');
	return response.data.map((vector) => quantize(/** @type {number[]} */ (vector)));
}
/** @type {Map<string,number[]>} */
let vectors = new Map();
let refreshedAt = 0;
/** @type {Promise<void>|undefined} */
let loading;
export const VECTOR_SNAPSHOT_KEY = `search-vector-snapshot:${EMBEDDING_VERSION}`;
/** @param {Map<string,number[]>} entries */
export function encodeVectorSnapshot(entries) {
	return Buffer.from(
		gzipSync(strToU8(JSON.stringify({ model: EMBEDDING_VERSION, entries: [...entries] })))
	).toString('base64');
}
/** @param {string} encoded @returns {Map<string,number[]>} */
export function decodeVectorSnapshot(encoded) {
	const data = JSON.parse(strFromU8(gunzipSync(new Uint8Array(Buffer.from(encoded, 'base64')))));
	if (data.model !== EMBEDDING_VERSION || !Array.isArray(data.entries))
		throw new Error('Invalid search vector snapshot');
	const next = new Map();
	for (const [key, vector] of data.entries) {
		if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key) || !validVector(vector))
			throw new Error('Invalid cached search vector');
		next.set(key, vector);
	}
	return next;
}
/** @typedef {NonNullable<Environment['CONTENT_MANIFEST']>} Store */
const dimensions = 384;
/** @param {string} key */
const matrixKey = (key) => 'search-matrix:v1:' + EMBEDDING_VERSION + ':' + key;

// Only a complete, ordered matrix can skip passage hashing. A single missing
// vector leaves the existing per-hash lookup and bounded warmup in charge.
/** @param {Store} store @param {string} key @param {Catalog} catalog @param {Map<string,number[]>} entries */
export async function publishMatrix(store, key, catalog, entries) {
	const matrix = new Int8Array(catalog.passages.length * dimensions);
	let offset = 0;
	for (const passage of catalog.passages) {
		const vector = entries.get(passageKey(passage));
		if (
			!vector ||
			!validVector(vector) ||
			vector.some((n) => !Number.isInteger(n) || n < -127 || n > 127)
		)
			return false;
		matrix.set(vector, offset);
		offset += dimensions;
	}
	await writeArtifact(store, matrixKey(key), Buffer.from(matrix.buffer).toString('base64'));
	if (catalog.projection?.key === key)
		matrices.set(catalog, { value: Promise.resolve(matrix), retry: Infinity });
	return true;
}

/** @type {WeakMap<Catalog,{value:Promise<Int8Array|null>,retry:number,repairAttempted?:boolean}>} */
const matrices = new WeakMap();
/** @param {Catalog} catalog @param {Environment} env */
function loadMatrix(catalog, env) {
	const projection = catalog.projection,
		store = env.CONTENT_MANIFEST;
	if (!projection || !store) return null;
	const prior = matrices.get(catalog);
	if (prior && prior.retry > Date.now()) return prior.value;
	const value = readArtifact(store, matrixKey(projection.key))
		.then((raw) => {
			if (!raw) return null;
			const bytes = Buffer.from(raw, 'base64');
			if (bytes.length !== projection.passages * dimensions) return null;
			return new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		})
		.catch(() => null);
	// The model and all ordered inputs are immutable for this catalog.
	const state = { value, retry: Infinity };
	matrices.set(catalog, state);
	void value.then((data) => {
		if (!data) state.retry = Date.now() + 60_000;
	});
	return value;
}

/** @param {Catalog} catalog @param {Environment} env */
async function passageVectors(catalog, env) {
	const matrix = await loadMatrix(catalog, env);
	if (!matrix) await refresh(env);
	return matrix;
}

/** @param {D1Database} db */
async function readVectors(db) {
	const data = await db
		.prepare('SELECT key,vector FROM search_embeddings WHERE model=?')
		.bind(EMBEDDING_VERSION)
		.all();
	if (!data.success) throw new Error('Search embedding index unavailable');
	/** @type {Map<string,number[]>} */
	const next = new Map();
	for (const row of data.results) {
		const vector = JSON.parse(String(row.vector));
		if (validVector(vector)) next.set(String(row.key), vector);
	}
	return next;
}
/** Publish a derivative cache from the authoritative database. No model call.
 * @param {Environment} env @param {Catalog} [catalog]
 */
export async function publishVectorSnapshot(env, catalog) {
	if (!env.READ_COUNTERS || !env.CONTENT_MANIFEST) return null;
	const next = await readVectors(env.READ_COUNTERS);
	const encoded = encodeVectorSnapshot(next);
	await env.CONTENT_MANIFEST.put(VECTOR_SNAPSHOT_KEY, encoded);
	vectors = next;
	if (catalog?.projection) {
		await publishMatrix(env.CONTENT_MANIFEST, catalog.projection.key, catalog, next);
	}
	refreshedAt = Date.now();
	return { indexed: next.size, bytes: encoded.length };
}
/** @param {Environment} env */
async function refresh(env) {
	const db = env.READ_COUNTERS;
	if (!db || Date.now() - refreshedAt < 60_000) return;
	if (!loading)
		loading = (async () => {
			const cached = await env.CONTENT_MANIFEST?.get(VECTOR_SNAPSHOT_KEY);
			vectors = cached ? decodeVectorSnapshot(cached) : await readVectors(db);
			refreshedAt = Date.now();
		})().finally(() => {
			loading = undefined;
		});
	await loading;
}
/** Read the public snapshot alongside catalog I/O. The regular lookup shares
 * refresh()'s in-flight read and still owns the query, budget and deadline.
 * @param {App.Platform|undefined} platform @param {Catalog} [catalog] */
export function preloadSearchVectors(platform, catalog) {
	const env = platform?.env;
	if (env?.AI && env.READ_COUNTERS)
		void (catalog ? passageVectors(catalog, env) : refresh(env)).catch(() => {});
}
/** Populate one bounded batch, off the request path. Hashes prevent old bodies
 * from entering a new public catalog; only vectors (no article/query text) persist.
 * @param {Catalog} catalog @param {Environment} env
 */
export async function warmEmbeddings(catalog, env) {
	if (await loadMatrix(catalog, env)) return { remaining: 0, indexed: catalog.passages.length };
	await refresh(env);
	const missing = catalog.passages
		.filter((p) => !vectors.has(passageKey(p)))
		.map((p) => ({ text: embeddingText(p), key: passageKey(p) }));
	let batch = [...new Map(missing.map((p) => [p.key, p])).values()].slice(0, 32);
	if (!batch.length) {
		// A complete hash snapshot may have arrived after the original publication.
		// Repair the packed copy once per retry window, off the request path.
		const state = matrices.get(catalog);
		if (catalog.projection && state && env.CONTENT_MANIFEST && !state.repairAttempted) {
			state.repairAttempted = true;
			await publishMatrix(env.CONTENT_MANIFEST, catalog.projection.key, catalog, vectors);
		}
		return { remaining: 0, indexed: vectors.size };
	}
	// A KV snapshot can lag concurrent writers. Consult D1 for these hashes before
	// charging for inference again; the batched lookup stays below 100 SQL bindings.
	if (env.READ_COUNTERS) {
		const existing = await env.READ_COUNTERS.prepare(
			`SELECT key,vector FROM search_embeddings WHERE model=? AND key IN (${batch.map(() => '?').join(',')})`
		)
			.bind(EMBEDDING_VERSION, ...batch.map((p) => p.key))
			.all();
		if (!existing.success) throw new Error('Search vector lookup unavailable');
		for (const row of existing.results) {
			const vector = JSON.parse(String(row.vector));
			if (validVector(vector)) vectors.set(String(row.key), vector);
		}
		batch = batch.filter((p) => !vectors.has(p.key));
		if (!batch.length) {
			await publishVectorSnapshot(env, catalog);
			return {
				remaining: missing.filter((p) => !vectors.has(p.key)).length,
				indexed: vectors.size
			};
		}
	}
	const result = await embed(
		env,
		batch.map((p) => p.text)
	);
	if (!result || !env.READ_COUNTERS)
		return { remaining: missing.length, indexed: vectors.size, capped: true };
	const placeholders = batch.map(() => '(?,?,?)').join(',');
	const values = batch.flatMap((p, i) => [p.key, EMBEDDING_VERSION, JSON.stringify(result[i])]);
	const saved = await env.READ_COUNTERS.prepare(
		`INSERT INTO search_embeddings(key,model,vector) VALUES ${placeholders} ON CONFLICT(key) DO NOTHING RETURNING key`
	)
		.bind(...values)
		.all();
	if (!saved.success) throw new Error('Search embeddings could not persist');
	batch.forEach((p, i) => vectors.set(p.key, result[i]));
	await publishVectorSnapshot(env, catalog);
	return { remaining: missing.length - batch.length, indexed: vectors.size };
}
/** @type {Promise<unknown>|undefined} */
let warming;
/** @param {Catalog} catalog @param {App.Platform|undefined} platform */
export function scheduleEmbeddingWarmup(catalog, platform) {
	if (!platform?.env?.AI || !platform.context || warming) return;
	warming = warmEmbeddings(catalog, platform.env)
		.catch(() => {})
		.finally(() => {
			warming = undefined;
		});
	platform.context.waitUntil(warming);
}
/** @type {Map<string,Promise<number[]|null>>} */
const queries = new Map();
// Keep successful vectors only, keyed by the model-versioned digest. Never cache
// search results here because the public catalog and filters change independently.
const queryLimit = 128;
/** @type {Map<string,{vector:number[],expires:number}>} */
const recentQueries = new Map();
/** @param {Environment} env @param {string} q @param {App.Platform['context']} context */
async function queryVector(env, q, context) {
	const text = `Represent this sentence for searching relevant passages: ${q}`;
	const key = `search-query:${embeddingKey(text)}`;
	const recent = recentQueries.get(key);
	if (recent && recent.expires > Date.now()) return recent.vector;
	recentQueries.delete(key);
	const running = queries.get(key);
	if (running) return running;
	const pending = (async () => {
		const cached = await env.CONTENT_MANIFEST?.get(key);
		if (cached) {
			try {
				const vector = JSON.parse(cached);
				if (validVector(vector)) return vector;
			} catch {
				// Replace malformed cache entries through the normal budget gate.
			}
		}
		const result = await embed(env, [text]);
		if (!result) return null;
		const [vector] = result;
		if (env.CONTENT_MANIFEST) {
			const write = env.CONTENT_MANIFEST.put(key, JSON.stringify(vector), {
				expirationTtl: 86400 * 30
			}).catch(() => {});
			context?.waitUntil(write);
		}
		return vector;
	})();
	queries.set(key, pending);
	try {
		const vector = await pending;
		if (vector) {
			if (recentQueries.size >= queryLimit) {
				const oldest = recentQueries.keys().next();
				if (!oldest.done) recentQueries.delete(oldest.value);
			}
			recentQueries.set(key, { vector, expires: Date.now() + 5 * 60_000 });
		}
		return vector;
	} finally {
		queries.delete(key);
	}
}
/** Provider/index/budget failure leaves the complete BM25 engine available.
 * @param {Catalog} catalog @param {App.Platform|undefined} platform @param {string} q
 * @param {number} [deadlineMs]
 * @returns {Promise<{id:string,score:number}[]|null>}
 */
export async function semanticMatches(
	catalog,
	platform,
	q,
	deadlineMs = SEARCH_DEADLINES_MS.typeahead
) {
	const env = platform?.env;
	if (!q || !env?.AI || !env.READ_COUNTERS) return null;
	let timer;
	try {
		const work = (async () => {
			// Independent KV reads overlap; request-scoped binding wrappers do not
			// invalidate this worker isolate's short-lived public vector cache.
			const [matrix, query] = await Promise.all([
				passageVectors(catalog, env),
				queryVector(env, q, platform?.context)
			]);
			if (!query) return null;
			const matches = [];
			let indexed = false;
			let offset = 0;
			for (const passage of catalog.passages) {
				const vector = matrix
					? matrix.subarray(offset, offset + dimensions)
					: vectors.get(passageKey(passage));
				offset += dimensions;
				if (!vector) continue;
				indexed = true;
				const score = cosine(query, vector);
				if (score >= 0.6) matches.push({ id: passage.id, score });
			}
			return indexed ? matches.sort((a, b) => b.score - a.score).slice(0, 100) : null;
		})();
		// A deadline must not abandon a budgeted call before it caches its result.
		platform?.context?.waitUntil(work.then(() => {}).catch(() => {}));
		return await Promise.race([
			work,
			/** @type {Promise<null>} */ (
				new Promise((resolve) => {
					timer = setTimeout(() => resolve(null), deadlineMs);
				})
			)
		]);
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
	}
}
