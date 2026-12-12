import { parseQuery, maxInput } from '../search-filters.ts';
import { passagePreview, prepareAssistantSources } from './search-retrieval.ts';
import { openAnswer, readAnswer, ASSISTANT_RESERVATION_MICROS } from './search-answer.js';

const encoder = new TextEncoder();
/** @typedef {{AI?: {run(model:string,input:Record<string,unknown>,options?:Record<string,unknown>):Promise<unknown>}, READ_COUNTERS?:any, SEARCH_ASK_RATE_LIMITER?:{limit(input:{key:string}):Promise<{success:boolean}>}}} AssistantEnv */
/** @param {Request} request */
export async function readAssistantQuestion(request) {
	if (!(request.headers.get('content-type') || '').startsWith('application/json'))
		throw new Error('content-type');
	if (Number(request.headers.get('content-length') || 0) > 1024) throw new Error('body-size');
	const reader = request.body?.getReader();
	if (!reader) throw new Error('empty-body');
	const chunks = [];
	let bytes = 0;
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			bytes += value.byteLength;
			if (bytes > 1024) {
				await reader.cancel();
				throw new Error('body-size');
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const body = new Uint8Array(bytes);
	let offset = 0;
	for (const chunk of chunks) {
		body.set(chunk, offset);
		offset += chunk.length;
	}
	const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
	if (!value || typeof value.q !== 'string') throw new Error('question');
	if (value.q.length > maxInput) throw new Error('question');
	const query = parseQuery(value.q.trim());
	if (!query.text || query.error) throw new Error('question');
	return query;
}
/** @param {number} status @param {string} message */
function failure(status, message) {
	return Response.json({ error: message }, { status, headers: { 'Cache-Control': 'no-store' } });
}
/**
 * @typedef {ReturnType<import('./site-search.js').createSearchIndex>} Catalog
 */
/**
 * @param {Request} request
 * @param {URL} url
 * @param {AssistantEnv | undefined} env
 * @param {{
 *   dev:boolean,
 *   loadCatalog:(query:ReturnType<typeof parseQuery>)=>Promise<Catalog>,
 *   reserveBudget:(db:any,cost:number,purpose:string)=>Promise<boolean>,
 *   semantic?:(catalog:Catalog,text:string)=>ReturnType<typeof import('./search-embeddings.js').semanticMatches>,
 *   budgetDeadlineMs?:number,
 *   deadlineMs?:number
 * }} options
 */
export async function handleAssistantSearch(request, url, env, options) {
	if (request.method !== 'POST' || request.headers.get('origin') !== url.origin)
		return failure(403, 'Ask search requires a same-origin request');
	let query;
	try {
		query = await readAssistantQuestion(request);
	} catch {
		return failure(400, 'Enter a question of up to 120 characters');
	}
	if (options.dev || !env?.AI || !env.READ_COUNTERS || !env.SEARCH_ASK_RATE_LIMITER)
		return failure(503, 'Ask search is unavailable; regular search still works');
	const ip = request.headers.get('cf-connecting-ip');
	if (!ip || ip.length > 100)
		return failure(503, 'Ask search is unavailable; regular search still works');
	const key = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(ip))))
		.map((x) => x.toString(16).padStart(2, '0'))
		.join('');
	try {
		if (!(await env.SEARCH_ASK_RATE_LIMITER.limit({ key })).success)
			return failure(429, 'Please wait a minute before asking again');
	} catch {
		return failure(503, 'Ask search is temporarily unavailable');
	}
	const start = performance.now();
	let plan, indexed;
	try {
		const catalog = await options.loadCatalog(query);
		if (request.signal.aborted) return failure(499, 'Request cancelled');
		indexed = performance.now();
		const { semantic } = options;
		plan = prepareAssistantSources(
			catalog,
			query,
			semantic ? () => semantic(catalog, query.text) : undefined
		);
	} catch {
		return failure(503, 'Search is temporarily unavailable');
	}
	const retrieved = performance.now();
	const AI = env.AI;
	/** @type {ReadableStreamDefaultReader<Uint8Array> | undefined} */
	let providerReader;
	let cancelled = false;
	let cleanup = () => {};
	const stream = new ReadableStream({
		start(controller) {
			let ended = false;
			/** @type {number | undefined} */
			let budgetMs;
			/** @type {number | undefined} */
			let semanticMs;
			/** @param {string} event @param {unknown} data */
			const send = (event, data) => {
				if (!ended)
					controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
			};
			/** @param {string} status */
			const finish = (status) => {
				if (!ended) {
					// The response headers have already gone out with the first passages.
					send('done', { status, semanticMs, budgetMs });
					ended = true;
					clearTimeout(timer);
					request.signal.removeEventListener('abort', abort);
					controller.close();
				}
			};
			const abort = () => {
				cancelled = true;
				void providerReader?.cancel().catch(() => {});
				finish('cancelled');
			};
			const expire = () => {
				cancelled = true;
				void providerReader?.cancel().catch(() => {});
				finish('timeout');
			};
			/** @type {ReturnType<typeof setTimeout> | undefined} */
			let timer;
			cleanup = () => {
				ended = true;
				clearTimeout(timer);
				request.signal.removeEventListener('abort', abort);
			};
			request.signal.addEventListener('abort', abort, { once: true });
			if (request.signal.aborted) {
				abort();
				return;
			}
			/** @param {typeof plan.initial} sources @param {boolean} [pending] */
			const show = (sources, pending = false) =>
				send('sources', {
					pending,
					provisional: pending && plan.provisional,
					sources: sources.map(({ id, title, url, section, text }) => ({
						id,
						title,
						url,
						section,
						preview: passagePreview(text, query.text)
					}))
				});
			show(plan.initial, !!plan.refine);
			if (!plan.initial.length) {
				finish('empty');
				return;
			}
			void (async () => {
				try {
					let sources = plan.initial;
					if (plan.refine) {
						const started = performance.now();
						sources = await plan.refine();
						semanticMs = Math.round(performance.now() - started);
						if (cancelled) return;
						show(sources);
					}
					// A slow lookup must not consume the budget or generation window.
					timer = setTimeout(expire, options.budgetDeadlineMs ?? 10000);
					const before = performance.now();
					const reserved = await options.reserveBudget(
						env.READ_COUNTERS,
						ASSISTANT_RESERVATION_MICROS,
						'search-assistant'
					);
					budgetMs = Math.round(performance.now() - before);
					if (!reserved) {
						finish('unavailable');
						return;
					}
					if (cancelled) return;
					// The ledger has its own timeout. Give generation its full window.
					clearTimeout(timer);
					timer = setTimeout(expire, options.deadlineMs ?? 10000);
					providerReader = await openAnswer(AI, query.text, sources);
					if (cancelled) return;
					const emitted = await readAnswer(providerReader, sources.length, (text) =>
						send('token', { text })
					);
					finish(emitted ? 'complete' : 'unavailable');
				} catch {
					finish('unavailable');
				} finally {
					if (providerReader) {
						await providerReader.cancel().catch(() => {});
						providerReader.releaseLock();
					}
				}
			})();
		},
		cancel() {
			cleanup();
			cancelled = true;
			void providerReader?.cancel().catch(() => {});
		}
	});
	return new Response(stream, {
		headers: {
			'Content-Type': 'text/event-stream',
			'Server-Timing': `catalog;dur=${(indexed - start).toFixed(2)}, retrieval;dur=${(retrieved - indexed).toFixed(2)}`,
			'Cache-Control': 'no-store',
			'X-Content-Type-Options': 'nosniff'
		}
	});
}
