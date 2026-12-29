import { createHash } from 'node:crypto';
import { searchPassages } from '../search-passages.js';

// Bump when the Markdown splitter or anchor rules change. Only cache parsed
// public bodies. URLs, visibility and record identities always come from the current catalog.
const version = 'search-passages:v1';
/** @typedef {Map<string,ReturnType<typeof searchPassages>>} Bodies */
/** @typedef {NonNullable<NonNullable<App.Platform['env']>['CONTENT_MANIFEST']>} Store */

/** @param {Map<string,string>} articles */
export function compileBodies(articles) {
	return new Map(Array.from(articles, ([slug, markdown]) => [slug, searchPassages(markdown)]));
}

/** @param {string} raw @param {string} key @param {Map<string,string>} [articles] */
function decode(raw, key, articles) {
	const snapshot = JSON.parse(raw);
	if (snapshot.key !== key || !Array.isArray(snapshot.entries)) return;
	/** @type {Bodies} */
	const bodies = new Map();
	for (const [slug, rows] of snapshot.entries) {
		if ((articles && !articles.has(slug)) || !Array.isArray(rows)) return;
		for (const row of rows) {
			if (
				typeof row.text !== 'string' ||
				typeof row.heading !== 'string' ||
				typeof row.anchor !== 'string'
			)
				return;
		}
		bodies.set(slug, rows);
	}
	if (!articles || bodies.size === articles.size) return bodies;
}

/** @param {Map<string,string>} articles */
export function bodyKey(articles) {
	return (
		version +
		':' +
		createHash('sha256')
			.update(JSON.stringify([...articles]))
			.digest('hex')
	);
}

// Bump when the tokenizer, fields, Orama version or posting layout changes.
// The ordered public projection includes tags, redirect targets, snippets,
// titles and local talks. Repeated publication of identical inputs reuses the same key.
/** @param {string} body @param {import('../site-search.js').SearchResult[]} records */
export function lexicalKey(body, records) {
	return (
		'search-lexical:v2:' +
		createHash('sha256').update(body).update(JSON.stringify(records)).digest('hex')
	);
}

/** @param {string} key @param {string} data */
export function checksum(key, data) {
	return createHash('sha256').update(key).update(data).digest('hex');
}

/** @param {Store} store @param {string} key */
export async function readArtifact(store, key) {
	try {
		const raw = await store.get(key);
		if (raw && raw.slice(0, 64) === checksum(key, raw.slice(64))) return raw.slice(64);
	} catch {
		// Missing, unavailable or corrupt: use the current public projection.
	}
}

/** @param {Store} store @param {string} key @param {string} data */
export async function writeArtifact(store, key, data) {
	await store.put(key, checksum(key, data) + data, { expirationTtl: 7 * 86400 });
}

/** @param {Map<string,string>} articles @param {Store} store
 * @param {{waitUntil(promise:Promise<unknown>):void}} [context] @param {string} [key] */
export async function loadBodies(articles, store, context, key = bodyKey(articles)) {
	try {
		const raw = await store.get(key);
		const restored = raw && decode(raw, key, articles);
		if (restored) return restored;
	} catch {
		// KV is an optimization. The canonical public Markdown is already in hand.
	}
	const bodies = compileBodies(articles);
	const write = async () => {
		await store.put(key, JSON.stringify({ key, entries: [...bodies] }), {
			expirationTtl: 7 * 86400
		});
	};
	if (context) context.waitUntil(write().catch(() => {}));
	else await write();
	return bodies;
}

/** @typedef {{key:string,body:string,digest:string,passages:number,records:import('../site-search.js').SearchResult[]}} Projection */
/** A publication can reach this edge before its dependencies. Never use an
 * empty body or join another publication's sections to these public records.
 * @param {Store} store @param {Projection} projection */
export async function readPublishedBodies(store, projection) {
	const raw = await store.get(projection.body);
	const rows =
		raw && checksum(projection.body, raw) === projection.digest && decode(raw, projection.body);
	if (!rows) throw new Error('Search passages unavailable');
	return rows;
}

/** @param {Store} store @param {string} key */
export async function readProjection(store, key) {
	try {
		const raw = await readArtifact(store, key);
		if (!raw) return;
		const data = /** @type {Projection} */ (JSON.parse(raw));
		if (
			!Array.isArray(data.records) ||
			!Number.isSafeInteger(data.passages) ||
			data.passages < data.records.length ||
			!/^search-passages:v1:[a-f0-9]{64}$/.test(data.body) ||
			data.key !== lexicalKey(data.body, data.records)
		)
			return;
		return data;
	} catch {
		return;
	}
}
