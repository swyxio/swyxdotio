import { components, type AnyOrama } from '@orama/orama';
import { radix } from '@orama/orama/trees';

type Posting = [word: string, ids: number[], rank: number];
type SavedField = { words: Posting[]; sorted: number[]; lengths: number[]; average: number };

// Published fields support prefix lookup without recreating a radix node per word.
// Keep insertion order for the rare fuzzy fallback and traversal order for BM25 ties.
class PassageTree extends radix.RadixTree {
	private readonly postings = new Map<string, number[]>();
	private saved?: SavedField;
	private score?: ReturnType<typeof termScorer>;
	private fuzzyReady = false;

	override insert(word: string, id: number) {
		const ids = this.postings.get(word);
		if (ids) ids.push(id);
		else {
			this.postings.set(word, [id]);
			super.insert(word, id);
		}
	}

	dictionary() {
		const rank = new Map(Object.keys(super.find({ term: '' })).map((w, i) => [w, i]));
		const words = Array.from(this.postings, ([word, ids]): Posting => [word, ids, rank.get(word)!]);
		const sorted = words
			.map((_, i) => i)
			.sort((a, b) => (a === b ? 0 : words[a][0] < words[b][0] ? -1 : 1));
		return { words, sorted };
	}

	restore(field: SavedField, score: ReturnType<typeof termScorer>) {
		if (!Array.isArray(field.sorted) || field.sorted.length !== field.words.length)
			throw new Error('Invalid dictionary');
		this.saved = field;
		this.score = score;
	}

	override find(params: Parameters<radix.RadixTree['find']>[0]) {
		const { term, exact, tolerance } = params;
		if (this.saved && !tolerance) {
			const { sorted, words } = this.saved;
			let low = 0,
				high = sorted.length;
			while (low < high) {
				const mid = (low + high) >>> 1;
				if (words[sorted[mid]][0] < term) low = mid + 1;
				else high = mid;
			}
			const found: Posting[] = [];
			for (let i = low; i < sorted.length; i++) {
				const row = words[sorted[i]];
				if (exact ? row[0] !== term : !row[0].startsWith(term)) break;
				found.push(row);
			}
			const matches: Record<string, number[]> = Object.create(null);
			for (const [word, ids] of found.sort((a, b) => a[2] - b[2])) {
				this.score!(word, ids);
				matches[word] = ids;
			}
			return matches;
		}
		if (this.saved && !this.fuzzyReady) {
			for (const [word, ids] of this.saved.words) {
				this.postings.set(word, ids);
				super.insert(word, ids[0]);
			}
			this.fuzzyReady = true;
		}
		const matches = super.find(params);
		for (const word of Object.keys(matches)) {
			const ids = this.postings.get(word)!;
			this.score?.(word, ids);
			matches[word] = ids;
		}
		return matches;
	}
}

// Use the component API for this append-only string index. The stock scorer
// recounts each token in the entire field; deduplication makes that count 1.
export function passageIndex(): ReturnType<typeof components.index.createIndex> {
	const defaults = components.index.createIndex();
	return {
		...defaults,
		create(...args) {
			const index = defaults.create(...args);
			for (const [field, tree] of Object.entries(index.indexes)) {
				if (tree.type !== 'Radix') throw new Error('Passage fields must be strings');
				tree.node = new PassageTree();
				index.tokenOccurrences[field] = Object.create(null);
			}
			return index;
		},
		insert(_, index, field, id, internalId, value, _type, lang, tokenizer, count) {
			const tree = index.indexes[field];
			if (tree.type !== 'Radix' || typeof value !== 'string')
				throw new Error('Passage fields must be strings');
			const tokens = tokenizer.tokenize(value, lang, field, false);
			defaults.insertDocumentScoreParameters(index, field, id, tokens, count);
			const freq = (index.frequencies[field][internalId] = Object.create(null));
			const counts = index.tokenOccurrences[field];
			const weight = tokens.length ? 1 / tokens.length : 0;
			for (const token of tokens) {
				freq[token] = weight;
				counts[token] = (counts[token] ?? 0) + 1;
				tree.node.insert(token, internalId);
			}
		}
	};
}

type Index = ReturnType<ReturnType<typeof components.index.createIndex>['create']>;

// Orama's default JSON contains only the first ID from each radix node.
// Keep our complete posting lists in insertion order, plus the BM25 inputs.
// The stored averages preserve the exact floating-point accumulation order.
export function savePostings(index: Index) {
	const fields: Record<string, SavedField> = {};
	for (const [field, tree] of Object.entries(index.indexes)) {
		if (!(tree.node instanceof PassageTree)) throw new Error('Expected passage tree');
		fields[field] = {
			...tree.node.dictionary(),
			lengths: Object.values(index.fieldLengths[field]) as number[],
			average: index.avgFieldLength[field]
		};
	}
	return fields;
}

// IDs are dense and stable for a given ordered projection. The caller always
// joins hits to the live passages by ID. No duplicate documents in the snapshot.
export function restorePostings(engine: AnyOrama, raw: string, count: number) {
	const fields: Record<string, SavedField> = JSON.parse(raw);
	const index = engine.data.index as Index;
	for (let i = 0; i < count; i++) {
		const id = String(i);
		const internalId = components.internalDocumentIDStore.getInternalDocumentId(
			engine.internalDocumentIDStore,
			id
		);
		engine.documentsStore.store(engine.data.docs, id, internalId, { id });
	}
	for (const [field, tree] of Object.entries(index.indexes)) {
		const { lengths, average } = fields[field];
		if (
			!(tree.node instanceof PassageTree) ||
			lengths.length !== count ||
			!Number.isFinite(average)
		)
			throw new Error('Invalid passage index');
		index.avgFieldLength[field] = average;
		index.fieldLengths[field] = [0, ...lengths];
		tree.node.restore(fields[field], termScorer(index, field, lengths));
	}
}

// Orama consults scores synchronously after find. Populate just the terms
// returned by this lookup and retain them for subsequent queries.
function termScorer(index: Index, field: string, lengths: number[]) {
	const freq = index.frequencies[field];
	const counts = index.tokenOccurrences[field];
	return (word: string, ids: number[]) => {
		if (counts[word] !== undefined) return;
		counts[word] = ids.length;
		for (const id of ids) (freq[id] ??= Object.create(null))[word] = 1 / lengths[id - 1];
	};
}
