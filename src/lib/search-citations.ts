import { Lexer, type Token, type Tokens } from 'marked';
export type AnswerSource = {
	id: number;
	title: string;
	section: string;
	url: string;
	preview: string;
};

type Citation = { number: number; url: string; label: string; previews: string[] };
export type AnswerPart =
	| string
	| Citation
	| {
			tag: 'p' | 'ul' | 'ol' | 'li' | 'strong' | 'em' | 'code';
			children: AnswerPart[];
	  };

// One visible number per destination. Distinct anchors in one article remain separate.
export function citeAnswer(answer: string, sources: AnswerSource[]) {
	const citations = new Map<string, Citation>();

	// Allocate numbers once in evidence order. Later tokens can cite a destination
	// in any order without removing a preview or changing its number.
	const byId = new Map<number, Citation>();
	for (const source of sources) {
		let citation = citations.get(source.url);
		if (!citation) {
			citation = {
				number: citations.size + 1,
				url: source.url,
				label: [source.title, source.section].filter(Boolean).join(' · '),
				previews: []
			};
			citations.set(source.url, citation);
		}
		if (source.preview && !citation.previews.includes(source.preview))
			citation.previews.push(source.preview);
		byId.set(source.id, citation);
	}

	function inline(answer: string) {
		const parts: AnswerPart[] = [];
		// Gemma can emit both [1, 2] and [1] [2]. A partial marker stays text until complete.
		let cursor = 0;
		for (const match of answer.matchAll(/\[\d+(?:,\s*\d+)*\](?:[ \t]*\[\d+(?:,\s*\d+)*\])*/g)) {
			parts.push(answer.slice(cursor, match.index));
			const group = new Set<Citation>();
			for (const id of match[0].match(/\d+/g) ?? []) {
				const citation = byId.get(Number(id));
				if (citation) group.add(citation);
			}
			parts.push(...group);
			cursor = match.index + match[0].length;
		}
		parts.push(answer.slice(cursor));

		return parts;
	}
	// Allow only structural formatting. Never use model-provided HTML, URLs or attributes.
	function render(tokens: Token[]): AnswerPart[] {
		const parts: AnswerPart[] = [];
		for (const token of tokens) {
			if (token.type === 'space' || token.type === 'def') continue;
			if (token.type === 'list') {
				const list = token as Tokens.List;
				parts.push({
					tag: list.ordered ? 'ol' : 'ul',
					children: list.items.map((item) => ({ tag: 'li', children: render(item.tokens) }))
				});
			} else if (token.type === 'code' || token.type === 'codespan') {
				parts.push({
					tag: 'code',
					children: [token.type === 'code' ? token.text : token.raw.replace(/^`+|`+$/g, '')]
				});
			} else if ('tokens' in token && token.tokens) {
				const children = render(token.tokens);
				const tag = token.type === 'heading' ? 'strong' : token.type;
				if (tag === 'strong' || tag === 'em' || tag === 'paragraph')
					parts.push({ tag: tag === 'paragraph' ? 'p' : tag, children });
				else parts.push(...children);
			} else if (token.type !== 'image' && token.type !== 'html') {
				parts.push(...inline(token.type === 'escape' ? token.text : token.raw));
			}
		}
		return parts;
	}
	const parts = render(Lexer.lex(answer));
	return { parts, citations: [...citations.values()] };
}
