import { components, type AnyOrama } from '@orama/orama';
import { radix } from '@orama/orama/trees';

// The catalog is immutable. Its tokenizer emits each word once per field and
// passage, in insertion order. Keep the IDs together and walk the radix tree
// only for new words. Orama still decides prefix matches, typos and BM25 rank.
class PassageTree extends radix.RadixTree {
	private readonly postings = new Map<string, number[]>();

	override insert(word: string, id: number) {
		const ids = this.postings.get(word);
		if (ids) ids.push(id);
		else {
			this.restore(word, [id]);
		}
	}

	entries() {
		return [...this.postings];
	}

	restore(word: string, ids: number[]) {
		this.postings.set(word, ids);
		super.insert(word, ids[0]);
	}

	override find(params: Parameters<radix.RadixTree['find']>[0]) {
		const matches = super.find(params);
		for (const word of Object.keys(matches)) matches[word] = this.postings.get(word)!;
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
type SavedField = { words: [string, number[]][]; lengths: number[]; average: number };

// Orama's default JSON contains only the first ID from each radix node.
// Keep our complete posting lists in insertion order, plus the BM25 inputs.
// The stored averages preserve the exact floating-point accumulation order.
export function savePostings(index: Index) {
	const fields: Record<string, SavedField> = {};
	for (const [field, tree] of Object.entries(index.indexes)) {
		if (!(tree.node instanceof PassageTree)) throw new Error('Expected passage tree');
		fields[field] = {
			words: tree.node.entries(),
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
		const { words, lengths, average } = fields[field];
		if (
			!(tree.node instanceof PassageTree) ||
			lengths.length !== count ||
			!Number.isFinite(average)
		)
			throw new Error('Invalid passage index');
		const freq = index.frequencies[field];
		const counts = index.tokenOccurrences[field];
		index.avgFieldLength[field] = average;
		for (let i = 0; i < count; i++) {
			index.fieldLengths[field][i + 1] = lengths[i];
			freq[i + 1] = Object.create(null);
		}
		for (const [word, ids] of words) {
			tree.node.restore(word, ids);
			counts[word] = ids.length;
			for (const id of ids) freq[id]![word] = 1 / lengths[id - 1];
		}
	}
}
