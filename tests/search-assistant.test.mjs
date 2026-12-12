import { parseQuery } from '../src/lib/search-filters.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSearchIndex, projectSearchCatalog } from '../src/lib/server/site-search.js';
import {
	createAnswerFilter,
	extractAssistantDelta,
	ASSISTANT_RESERVATION_MICROS
} from '../src/lib/server/search-answer.js';
import { retrieveAssistantSources } from '../src/lib/server/search-retrieval.ts';
import {
	readAssistantQuestion,
	handleAssistantSearch
} from '../src/lib/server/search-assistant.js';
const base = 'https://swyx.io';
const items = [
	{
		title: 'CFP Advice',
		slug: 'cfp-advice',
		category: 'essay',
		content:
			'# Pick a Topic\n\nFind the intersection between your own interests and what the audience wants.\n\n' +
			'Useful conference advice. '.repeat(60)
	},
	{
		title: 'Private conference advice',
		slug: 'private',
		isPrivate: true,
		content: 'Secret advice.'
	}
];
const catalog = createSearchIndex(projectSearchCatalog(items), items);
function request(q = 'conference advice', headers = {}) {
	return new Request(base + '/api/search/ask', {
		method: 'POST',
		headers: {
			origin: base,
			'content-type': 'application/json',
			'cf-connecting-ip': '192.0.2.1',
			...headers
		},
		body: JSON.stringify({ q })
	});
}
function setup(overrides = {}) {
	const calls = [],
		reservations = [];
	const env = {
		AI: {
			async run(...args) {
				calls.push(args);
				return new ReadableStream({
					start(c) {
						c.enqueue(
							new TextEncoder().encode(
								'data: {"response":"Try a conference topic [1]."}\n\ndata: [DONE]\n\n'
							)
						);
						c.close();
					}
				});
			}
		},
		READ_COUNTERS: {},
		SEARCH_ASK_RATE_LIMITER: {
			async limit({ key }) {
				assert.match(key, /^[a-f0-9]{64}$/);
				return { success: true };
			}
		},
		...overrides
	};
	const options = {
		dev: false,
		loadCatalog: async () => catalog,
		async reserveBudget(...args) {
			reservations.push(args);
			return true;
		}
	};
	return { env, options, calls, reservations };
}
test('retrieval uses public full passages and matching heading URLs with bounded UTF-8 context', async () => {
	const sources = await retrieveAssistantSources(catalog, parseQuery('conference advice'));
	assert.equal(sources[0].title, 'CFP Advice');
	assert.equal(sources[0].url, '/cfp-advice#pick-a-topic');
	assert.match(sources[0].text, /intersection/);
	assert(sources.every((s) => !s.url.includes('private')));
	assert(sources.reduce((sum, s) => sum + new TextEncoder().encode(s.text).length, 0) <= 5000);
	assert.deepEqual(await retrieveAssistantSources(catalog, parseQuery('zzzzzzzzzzz')), []);
});
test('answer filter suppresses split reasoning and only emits known citation IDs', () => {
	const filter = createAnswerFilter(2);
	const chunks = [
		'<thi',
		'nk>private reasoning</thi',
		'nk>Useful [',
		'1] and [99',
		'] facts <b>bold</b> [2',
		'].'
	];
	assert.equal(
		chunks.map((x) => filter.push(x)).join('') + filter.push('', true),
		'Useful [1] and  facts bold [2].'
	);
	assert.equal(
		extractAssistantDelta({ choices: [{ delta: { reasoning_content: 'secret' } }] }),
		''
	);
	assert.equal(extractAssistantDelta({ choices: [{ delta: { content: 'public' } }] }), 'public');
	assert.equal(extractAssistantDelta({ response: 'old style' }), 'old style');
});
test('request validation rejects oversized chunked JSON and invalid questions', async () => {
	await assert.rejects(readAssistantQuestion(request('x'.repeat(121))));
	await assert.rejects(readAssistantQuestion(request('   ')));
	await assert.rejects(
		readAssistantQuestion(request('question', { 'content-type': 'text/plain' }))
	);
	const body = new ReadableStream({
		start(c) {
			c.enqueue(new Uint8Array(600));
			c.enqueue(new Uint8Array(600));
			c.close();
		}
	});
	await assert.rejects(
		readAssistantQuestion(
			new Request(base, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body,
				duplex: 'half'
			})
		),
		/body-size/
	);
});
test('same-origin, availability, and rate gates stop before inference', async () => {
	for (const condition of ['origin', 'dev', 'limiter', 'rate', 'ip']) {
		const { env, options, calls } = setup();
		let req = request();
		if (condition === 'origin') req = request('question', { origin: 'https://evil.example' });
		if (condition === 'dev') options.dev = true;
		if (condition === 'limiter') delete env.SEARCH_ASK_RATE_LIMITER;
		if (condition === 'rate') env.SEARCH_ASK_RATE_LIMITER.limit = async () => ({ success: false });
		if (condition === 'ip') req.headers.delete('cf-connecting-ip');
		const response = await handleAssistantSearch(req, new URL(req.url), env, options);
		assert.equal(response.status, condition === 'origin' ? 403 : condition === 'rate' ? 429 : 503);
		assert.equal(calls.length, 0);
	}
});
test('empty retrieval is streamed without paying for inference', async () => {
	const { env, options, calls, reservations } = setup();
	const req = request('zzzzzzzzzzz');
	const response = await handleAssistantSearch(req, new URL(req.url), env, options);
	const text = await response.text();
	assert.match(text, /"sources":\[\]/);
	assert.match(text, /"status":"empty"/);
	assert.equal(calls.length, 0);
	assert.equal(reservations.length, 0);
});
test('one reserved non-thinking model call streams safe tokens and bounded passage previews', async () => {
	const { env, options, calls, reservations } = setup();
	env.AI.run = async (...args) => {
		calls.push(args);
		const frame =
			'data: {"choices":[{"delta":{"reasoning_content":"secret"}}]}\r\n\r\ndata: {"choices":[{"delta":{"content":"Choose a topic ["}}]}\n\ndata: {"choices":[{"delta":{"content":"1]. [80]"}}]}\n\ndata: [DONE]\n\n';
		const bytes = new TextEncoder().encode(frame);
		return new ReadableStream({
			start(c) {
				for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7));
				c.close();
			}
		});
	};
	const req = request();
	const response = await handleAssistantSearch(req, new URL(req.url), env, options);
	const raw = await response.text();
	const events = raw
		.split('\n\n')
		.filter(Boolean)
		.map((frame) => ({
			event: frame.split('\n')[0].slice(7),
			data: JSON.parse(frame.split('\n')[1].slice(6))
		}));
	assert.equal(events[0].event, 'sources');
	assert(!('text' in events[0].data.sources[0]));
	assert.match(events[0].data.sources[0].preview, /intersection|conference advice/i);
	assert.ok(events[0].data.sources.every((s) => s.preview.length <= 242));
	assert.equal(
		events
			.filter((x) => x.event === 'token')
			.map((x) => x.data.text)
			.join(''),
		'Choose a topic [1]. '
	);
	assert.equal(events.at(-1).data.status, 'complete');
	assert.ok(events.at(-1).data.budgetMs >= 0);
	assert.equal(calls.length, 1);
	assert.equal(calls[0][0], '@cf/google/gemma-4-26b-a4b-it');
	const input = calls[0][1];
	assert.equal(input.stream, true);
	assert.equal(input.max_completion_tokens, 450);
	assert.equal(input.chat_template_kwargs.enable_thinking, false);
	assert.equal(JSON.parse(input.messages[1].content).question, 'conference advice');
	assert.equal(calls[0][2].gateway.id, 'swyx-shared');
	assert.deepEqual(reservations, [
		[env.READ_COUNTERS, ASSISTANT_RESERVATION_MICROS, 'search-assistant']
	]);
	assert(ASSISTANT_RESERVATION_MICROS > 9000 * 0.1 + input.max_completion_tokens * 0.3);
});
test('slow provider reaches deadline once and cancels late stream without retry', async () => {
	const { env, options, calls, reservations } = setup();
	let cancelled = 0;
	env.AI.run = async (...args) => {
		calls.push(args);
		await new Promise((r) => setTimeout(r, 25));
		return new ReadableStream({
			cancel() {
				cancelled++;
			}
		});
	};
	options.deadlineMs = 5;
	const req = request();
	const response = await handleAssistantSearch(req, new URL(req.url), env, options);
	assert.match(await response.text(), /"status":"timeout"/);
	await new Promise((r) => setTimeout(r, 35));
	assert.equal(calls.length, 1);
	assert.equal(cancelled, 1);
	assert.equal(reservations.length, 1);
});
test('provider DONE closes public stream and cancels an upstream that remains open', async () => {
	const { env, options, calls } = setup();
	let cancelled = 0;
	env.AI.run = async (...args) => {
		calls.push(args);
		return new ReadableStream({
			start(c) {
				c.enqueue(new TextEncoder().encode('data: {"response":"Answer [1]"}\n\ndata: [DONE]\n\n'));
			},
			cancel() {
				cancelled++;
			}
		});
	};
	const req = request();
	const response = await handleAssistantSearch(req, new URL(req.url), env, options);
	assert.match(await response.text(), /"status":"complete"/);
	assert.equal(cancelled, 1);
	assert.equal(calls.length, 1);
});
test('provider failure keeps the reservation and does not retry', async () => {
	const { env, options, calls, reservations } = setup();
	env.AI.run = async (...args) => {
		calls.push(args);
		throw new Error('provider failure');
	};
	const req = request();
	const response = await handleAssistantSearch(req, new URL(req.url), env, options);
	assert.match(await response.text(), /"status":"unavailable"/);
	assert.equal(calls.length, 1);
	assert.equal(reservations.length, 1);
});

test('answers use article prose rather than metadata-only talks and related-link lists', async () => {
	const items = [
		{
			title: 'Learn In Public',
			slug: 'learn',
			category: 'essay',
			content:
				'# Practice\n\nCreate something useful as you learn in public. Share small notes and accept corrections.\n\n# Related links\n\nLearn public learn public learn public other link resources.'
		},
		{
			title: 'Learn In Public',
			slug: 'talk',
			category: 'talk',
			instances: [{ video: 'https://youtube.com/example' }],
			description: 'Learn public learn public.'
		}
	];
	const sources = await retrieveAssistantSources(
		createSearchIndex(projectSearchCatalog(items), items),
		parseQuery('How should I learn in public?')
	);
	assert(sources.length);
	assert(sources.every((s) => s.url === '/learn#practice'));
	assert.match(sources[0].text, /accept corrections/);
});

test('specific questions favor passages matching the complete query before partial matches', async () => {
	const items = [
		{
			title: 'CFP Advice',
			slug: 'cfp',
			category: 'essay',
			content:
				'# Pick a Topic\n\nPick a topic for your conference talk at the intersection of your interests and what the audience wants.'
		},
		{
			title: 'Conference Talks',
			slug: 'recording',
			category: 'essay',
			content:
				'# During the Talk\n\nThis conference talk is a talk about recording a conference talk. Check your microphone before the talk.'
		}
	];
	const sources = await retrieveAssistantSources(
		createSearchIndex(projectSearchCatalog(items), items),
		parseQuery('How do I pick a topic for my conference talk?')
	);
	assert.equal(sources[0].url, '/cfp#pick-a-topic');
	assert(sources.every((s) => s.title === 'CFP Advice'));
});

test('filtered answers use only eligible passages and never spend for excluded passages', async () => {
	const docs = [
		{
			title: 'One',
			slug: 'one',
			date: '2024-07-01',
			tags: ['career'],
			content: 'Write a small public note every day to learn by teaching a new topic.'
		},
		{
			title: 'Two',
			slug: 'two',
			date: '2022-07-01',
			tags: ['career'],
			content: 'A public note may include unrelated material that must stay out of scope.'
		}
	];
	const index = createSearchIndex(projectSearchCatalog(docs), docs);
	for (const filters of [
		'after:2023 before:2025 tag:career source:swyx.io',
		'year:2024',
		'-unrelated',
		'-year:2022'
	]) {
		const { env, options, calls } = setup();
		options.loadCatalog = async () => index;
		const req = request('"public note" ' + filters);
		const response = await handleAssistantSearch(req, new URL(req.url), env, options);
		assert.match(await response.text(), /"status":"complete"/);
		const prompt = JSON.parse(calls[0][1].messages[1].content);
		assert.equal(prompt.question, 'public note');
		assert.deepEqual(
			prompt.excerpts.map((e) => e.title),
			['One']
		);
	}
	for (const filter of [
		'type:podcast',
		'source:example.com',
		'before:2020',
		'tag:unknown',
		'-advice'
	]) {
		const { env, options, calls, reservations } = setup();
		const req = request('conference advice ' + filter);
		const response = await handleAssistantSearch(req, new URL(req.url), env, options);
		assert.match(await response.text(), /"status":"empty"/);
		assert.equal(calls.length + reservations.length, 0);
	}
});

test('two subjects share one model call and one budget reservation, with stage timings', async () => {
	const docs = ['Public Learning', 'Creative Practice'].map((title, i) => ({
		title,
		slug: 'essay-' + i,
		content: 'This is an independently published essay with enough text for a grounded citation.'
	}));
	const { env, options, calls, reservations } = setup();
	options.loadCatalog = async () => createSearchIndex(projectSearchCatalog(docs), docs);
	const req = request('Compare Public Learning with Creative Practice');
	const response = await handleAssistantSearch(req, new URL(req.url), env, options);
	assert.match(response.headers.get('Server-Timing'), /^catalog;dur=[\d.]+, retrieval;dur=[\d.]+$/);
	assert.match(await response.text(), /"status":"complete"/);
	assert.equal(calls.length, 1);
	assert.equal(reservations.length, 1);
	const prompt = JSON.parse(calls[0][1].messages[1].content);
	assert.deepEqual(
		prompt.excerpts.map((e) => e.title),
		docs.map((d) => d.title)
	);
	assert.equal(prompt.question, 'Compare Public Learning with Creative Practice');
});

test('EOF without DONE flushes the last provider frame and grouped chunk boundaries once', async () => {
	const { env, options } = setup();
	env.AI.run = async () =>
		new ReadableStream({
			start(c) {
				c.enqueue(
					new TextEncoder().encode('data: {"response":"  Hi ["}\n\ndata: {"response":"1]"}')
				);
				c.close();
			}
		});
	const req = request();
	const response = await handleAssistantSearch(req, new URL(req.url), env, options);
	const events = (await response.text())
		.trim()
		.split('\n\n')
		.map((f) => JSON.parse(f.split('data: ')[1]));
	assert.equal(events.map((e) => e.text ?? '').join(''), 'Hi [1]');
	assert.deepEqual(
		events.filter((e) => e.status).map((e) => e.status),
		['complete']
	);
});

test('readers receive passages while budget is pending, and a denial or cancellation prevents inference', async () => {
	for (const cancel of [false, true]) {
		const { env, options, calls } = setup();
		const budget = Promise.withResolvers();
		options.reserveBudget = () => budget.promise;
		const req = request();
		const response = await handleAssistantSearch(req, new URL(req.url), env, options);
		const reader = response.body.getReader();
		assert.match(new TextDecoder().decode((await reader.read()).value), /^event: sources/);
		if (cancel) await reader.cancel();
		budget.resolve(cancel);
		if (!cancel)
			assert.match(new TextDecoder().decode((await reader.read()).value), /"status":"unavailable"/);
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(calls.length, 0);
	}
});

test('a slow reservation does not consume the generation deadline', async () => {
	const { env, options, calls } = setup();
	options.deadlineMs = 10;
	options.budgetDeadlineMs = 500;
	options.reserveBudget = async () => {
		await new Promise((r) => setTimeout(r, 35));
		return true;
	};
	const req = request();
	const response = await handleAssistantSearch(req, new URL(req.url), env, options);
	const text = await response.text();
	assert.match(text, /"status":"complete"/);
	assert.equal(calls.length, 1);
});

test('a timed-out budget cannot start late inference or send a second completion', async () => {
	const { env, options, calls } = setup();
	const gate = Promise.withResolvers();
	options.budgetDeadlineMs = 5;
	options.reserveBudget = () => gate.promise;
	const req = request();
	const response = await handleAssistantSearch(req, new URL(req.url), env, options);
	const text = await response.text();
	assert.match(text, /event: sources/);
	assert.match(text, /"status":"timeout"/);
	assert.equal(text.match(/event: done/g).length, 1);
	gate.resolve(true);
	await new Promise((r) => setImmediate(r));
	assert.equal(calls.length, 0);
});

test(
	'keyword preview precedes a delayed lookup and the final ranked sources match the prompt',
	{ timeout: 2000 },
	async () => {
		const docs = [
			{
				title: 'React',
				slug: 'react',
				content: 'A discussion of the world outside React and how libraries evolve.'
			},
			{
				title: 'Help Timeouts',
				slug: 'help',
				content: 'Set a time limit for struggling, then ask a colleague for assistance.'
			}
		];
		const index = createSearchIndex(projectSearchCatalog(docs), docs);
		const help = index.passages.find((p) => !p.metadata && p.record.slug === 'help');
		for (const pinned of [false, true]) {
			const { env, options, calls, reservations } = setup();
			const gate = Promise.withResolvers();
			options.loadCatalog = async () => index;
			options.semantic = () => gate.promise;
			const req = request(pinned ? 'React' : 'When should I reach outside my team if stuck?');
			const response = await handleAssistantSearch(req, new URL(req.url), env, options);
			const reader = response.body.getReader();
			const read = async () =>
				JSON.parse(new TextDecoder().decode((await reader.read()).value).split('data: ')[1]);
			const initial = await read();
			assert.equal(initial.pending, true);
			assert.equal(initial.provisional, !pinned);
			assert.equal(initial.sources[0].url, '/react');
			assert.equal(initial.sources[0].text, undefined);
			assert.equal(reservations.length, 0);
			gate.resolve([{ id: help.id, score: 0.8 }]);
			const final = await read();
			assert.equal(final.pending, false);
			assert.deepEqual(
				final.sources.map((s) => s.url),
				pinned ? ['/react', '/help'] : ['/help', '/react']
			);
			if (pinned) assert.deepEqual(final.sources[0], initial.sources[0]);
			assert.deepEqual(
				final.sources.map((s) => s.id),
				[1, 2]
			);
			assert.ok((await read()).text);
			const done = await read();
			assert.equal(done.status, 'complete');
			assert.equal(typeof done.semanticMs, 'number');
			assert.equal(calls.length, 1);
			const prompt = JSON.parse(calls[0][1].messages[1].content);
			assert.deepEqual(
				prompt.excerpts.map((s) => [s.id, s.title]),
				final.sources.map((s) => [s.id, s.title])
			);
		}
	}
);

test(
	'cancel during semantic retrieval prevents answer spending and a failed lookup keeps keyword results',
	{ timeout: 2000 },
	async () => {
		for (const cancel of [false, true]) {
			const { env, options, calls, reservations } = setup();
			const gate = Promise.withResolvers();
			options.semantic = () => gate.promise;
			const req = request();
			const response = await handleAssistantSearch(req, new URL(req.url), env, options);
			const reader = response.body.getReader();
			assert.match(new TextDecoder().decode((await reader.read()).value), /"pending":true/);
			if (cancel) await reader.cancel();
			gate.reject(Error('lookup failed'));
			if (!cancel) {
				assert.match(
					new TextDecoder().decode((await reader.read()).value),
					/cfp-advice#pick-a-topic/
				);
				while (!(await reader.read()).done) {
					/* drain answer */
				}
			}
			await new Promise((resolve) => setImmediate(resolve));
			assert.equal(calls.length, cancel ? 0 : 1);
			assert.equal(reservations.length, cancel ? 0 : 1);
		}
	}
);
