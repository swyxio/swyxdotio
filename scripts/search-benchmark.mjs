// Compare fresh processes to avoid sharing Orama or Markdown warm-up across variants.
// The in-memory KV fixture isolates CPU work. It does not simulate network latency.
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { parseQuery } from '../src/lib/search-filters.ts';
import { retrieveAssistantSources } from '../src/lib/server/search-retrieval.ts';
import {
	createSearchIndex,
	parseSearchRedirects,
	projectSearchCatalog
} from '../src/lib/server/site-search.js';

const raw = readFileSync('test-results/search-catalog.json', 'utf8');
const path = 'test-results/search-passages.json';
const redirects = parseSearchRedirects(readFileSync('_redirects', 'utf8'));
const catalog = () => {
	const items = JSON.parse(raw);
	return createSearchIndex(projectSearchCatalog(items, redirects), items);
};
const mode = process.argv[2];
if (!mode) {
	await catalog().prepare({
		get: async () => null,
		put: async (_, value) => writeFileSync(path, value)
	});
	console.log(
		'Corpus SHA-256',
		createHash('sha256').update(raw).digest('hex'),
		'snapshot bytes',
		readFileSync(path).length
	);
	const rows = [];
	for (let i = 0; i < 5; i++)
		for (const variant of ['runtime', 'snapshot', 'empty']) {
			const row = JSON.parse(
				execFileSync(process.execPath, [process.argv[1], variant], { encoding: 'utf8' })
			);
			if (variant !== 'empty' && rows.length && row.result !== rows[0].result)
				throw Error('Retrieval changed');
			rows.push(row);
		}
	for (const variant of ['runtime', 'snapshot', 'empty']) {
		const samples = rows.filter((r) => r.mode === variant);
		const median = (key) =>
			samples
				.map((r) => r[key])
				.sort((a, b) => a - b)[2]
				.toFixed(1);
		console.log(
			variant,
			'median of 5 (ms)',
			Object.fromEntries(['cold', 'cpu', 'warm'].map((key) => [key, median(key)]))
		);
	}
	// Deliberately hard paraphrases, separate from the regression suite. Replay the
	// first Gemma tool call verbatim so an offline run never incurs model charges.
	const challenge = [
		[
			'How can I increase the chances of lucky breaks?',
			'/create-luck#luck-surface-area',
			'How to Create Luck'
		],
		[
			'How long should I spend stuck before reaching out to a teammate?',
			'/help-timeouts#personal-help-timeout-policy',
			'stuck teammate reaching out'
		],
		['How can I make serendipity more likely?', '/create-luck#luck-surface-area', 'serendipity'],
		[
			'How can I get better at coding by rebuilding existing software?',
			'/clone-open-source-apps',
			'rebuilding software coding skills'
		],
		[
			'How do I pick a subject for a conference presentation?',
			'/cfp-advice#pick-a-topic',
			'conference presentation topics'
		],
		['How do I share what I study online?', '/learn-in-public', 'How to Thought Lead']
	];
	const index = catalog();
	const compare = [];
	for (const [question, url, rewrite] of challenge) {
		const query = parseQuery(question);
		const hit = async (text) =>
			(await retrieveAssistantSources(index, { ...query, text })).some((s) => s.url === url);
		compare.push({ question, direct: await hit(query.text), rewrite, retry: await hit(rewrite) });
	}
	console.table(compare);
} else {
	const snapshot = mode === 'snapshot' ? readFileSync(path, 'utf8') : null;
	const query = parseQuery(
		mode === 'empty'
			? 'How can I learn in public? type:article year:1901'
			: 'How do I choose a topic for my first conference talk?'
	);
	const start = performance.now(),
		before = process.cpuUsage();
	const index = catalog();
	if (snapshot)
		await index.prepare({
			get: async () => snapshot,
			put: async () => {
				throw Error('Snapshot missed');
			}
		});
	const find = () => retrieveAssistantSources(index, query);
	const result = JSON.stringify(await find());
	const cpu = process.cpuUsage(before),
		cold = performance.now() - start;
	const warmStart = performance.now();
	for (let i = 0; i < 10; i++) await find();
	console.log(
		JSON.stringify({
			mode,
			cold,
			cpu: (cpu.user + cpu.system) / 1000,
			warm: (performance.now() - warmStart) / 10,
			result
		})
	);
}
