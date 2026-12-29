import { components } from '@orama/orama';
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
			this.postings.set(word, [id]);
			super.insert(word, id);
		}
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
