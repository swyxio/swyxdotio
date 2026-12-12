import fixture from '../tests/fixtures/search-paraphrases.json' with { type: 'json' };
import {
	embeddingKey,
	embeddingText,
	EMBEDDING_VERSION
} from '../src/lib/server/search-embeddings.js';
import { parseQuery } from '../src/lib/search-filters.ts';
import { retrieveAssistantSources } from '../src/lib/server/search-retrieval.ts';

// Replay recorded BGE hits by content digest. Numeric passage
// IDs shift whenever an article is added or reordered in the public catalog.
export function paraphrases(catalog) {
	if (fixture.model !== EMBEDDING_VERSION) throw Error('Refresh the recorded search model scores');
	const ids = new Map(
		catalog.passages.map((p) => [embeddingKey(embeddingText(p)).slice(0, 20), p.id])
	);
	return fixture.cases.map(({ question, target, rewrite, maxRank, hits }) => ({
		question,
		target,
		maxRank,
		async evaluate() {
			const query = parseQuery(question);
			const matches = hits.flatMap(([hash, score]) =>
				ids.has(hash) ? [{ id: ids.get(hash), score }] : []
			);
			if (matches.length < 2) throw Error('Refresh stale search scores for ' + question);
			// Distinguish a retrieval miss from a candidate that lost during ranking.
			const candidate =
				matches.findIndex(({ id }) => {
					const p = catalog.passages[Number(id)];
					return (
						!p.metadata && p.record.url.split('#')[0] + (p.anchor ? '#' + p.anchor : '') === target
					);
				}) + 1 || null;
			const rank = (sources) => sources.findIndex((s) => s.url === target) + 1 || null;
			return {
				question,
				direct: rank(await retrieveAssistantSources(catalog, query)),
				candidate,
				hybrid: rank(await retrieveAssistantSources(catalog, query, async () => matches)),
				retry: rank(await retrieveAssistantSources(catalog, { ...query, text: rewrite }))
			};
		}
	}));
}
