import { paraphrases } from './search-paraphrases.mjs';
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

const raw = readFileSync('.search-cache/search-catalog.json', 'utf8');
const postings = '.search-cache/search-postings.json';
const path = '.search-cache/search-passages.json';
const redirects = parseSearchRedirects(readFileSync('_redirects', 'utf8'));
const catalog = () => {
	const items = JSON.parse(raw);
	return createSearchIndex(projectSearchCatalog(items, redirects), items);
};
const mode = process.argv[2];
if (!mode) {
	await catalog().publish({
		get: async () => null,
		put: async (key, value) =>
			writeFileSync(key.startsWith('search-lexical:') ? postings : path, value)
	});
	console.log(
		'Corpus SHA-256',
		createHash('sha256').update(raw).digest('hex'),
		'snapshot bytes',
		readFileSync(path).length,
		'postings bytes',
		readFileSync(postings).length
	);
	const rows = [];
	for (let i = 0; i < 5; i++)
		for (const variant of ['runtime', 'snapshot', 'restored', 'empty']) {
			const row = JSON.parse(
				execFileSync(process.execPath, [process.argv[1], variant], { encoding: 'utf8' })
			);
			if (variant !== 'empty' && rows.length && row.result !== rows[0].result)
				throw Error('Retrieval changed');
			rows.push(row);
		}
	for (const variant of ['runtime', 'snapshot', 'restored', 'empty']) {
		const samples = rows.filter((r) => r.mode === variant);
		const median = (key) =>
			samples
				.map((r) => r[key])
				.sort((a, b) => a - b)[2]
				.toFixed(1);
		console.log(
			variant,
			'median of 5 (ms)',
			Object.fromEntries(['cold', 'buildIndex', 'cpu', 'warm'].map((key) => [key, median(key)]))
		);
	}
	console.log(
		'Passage rank for keyword, BGE candidate, hybrid and recorded Gemma rewrite (null = miss)'
	);
	const rowsByQuestion = [];
	for (const item of paraphrases(catalog())) rowsByQuestion.push(await item.evaluate());
	console.table(rowsByQuestion);
} else {
	const snapshot = mode === 'snapshot' || mode === 'restored' ? readFileSync(path, 'utf8') : null;
	const lexical = mode === 'restored' ? readFileSync(postings, 'utf8') : null;
	const query = parseQuery(
		mode === 'empty'
			? 'How can I learn in public? type:article year:1901'
			: 'How do I choose a topic for my first conference talk?'
	);
	const start = performance.now(),
		before = process.cpuUsage();
	const index = catalog();
	if (snapshot)
		await index.prepare(
			{
				get: async (key) => (key.startsWith('search-lexical:') ? lexical : snapshot),
				put: async () => {
					throw Error('Snapshot missed');
				}
			},
			undefined,
			!!lexical
		);
	const buildStart = performance.now();
	if (mode !== 'empty') void index.engine;
	const buildIndex = performance.now() - buildStart;
	if (lexical && !index.restored) throw Error('Lexical snapshot missed');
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
			buildIndex,
			cpu: (cpu.user + cpu.system) / 1000,
			warm: (performance.now() - warmStart) / 10,
			result
		})
	);
}
