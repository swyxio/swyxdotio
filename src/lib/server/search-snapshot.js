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

/** @param {string} raw @param {string} key @param {Map<string,string>} articles */
function decode(raw, key, articles) {
	const snapshot = JSON.parse(raw);
	if (snapshot.key !== key || !Array.isArray(snapshot.entries)) return;
	/** @type {Bodies} */
	const bodies = new Map();
	for (const [slug, rows] of snapshot.entries) {
		if (!articles.has(slug) || !Array.isArray(rows)) return;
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
	if (bodies.size === articles.size) return bodies;
}

/** @param {Map<string,string>} articles @param {Store} store
 * @param {{waitUntil(promise:Promise<unknown>):void}} [context] */
export async function loadBodies(articles, store, context) {
	const key =
		version +
		':' +
		createHash('sha256')
			.update(JSON.stringify([...articles]))
			.digest('hex');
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
