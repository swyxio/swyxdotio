export type AnswerSource = {
	id: number;
	title: string;
	section: string;
	url: string;
	preview: string;
};

type Citation = { number: number; url: string; label: string; previews: string[] };
type Part = string | Citation;

// One visible number per destination. Distinct anchors in one article remain separate.
export function citeAnswer(answer: string, sources: AnswerSource[]) {
	const citations = new Map<string, Citation>();
	const parts: Part[] = [];
	function cite(source: AnswerSource) {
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
		return citation;
	}

	// Gemma can emit both [1, 2] and [1] [2]. A partial marker stays text until complete.
	let cursor = 0;
	for (const match of answer.matchAll(/\[\d+(?:,\s*\d+)*\](?:[ \t]*\[\d+(?:,\s*\d+)*\])*/g)) {
		parts.push(answer.slice(cursor, match.index));
		const group = new Set<Citation>();
		for (const id of match[0].match(/\d+/g) ?? []) {
			const source = sources.find((s) => s.id === Number(id));
			if (source) group.add(cite(source));
		}
		parts.push(...group);
		cursor = match.index + match[0].length;
	}
	parts.push(answer.slice(cursor));
	// For an uncited answer, readers can still inspect what the assistant saw.
	if (!citations.size) sources.forEach(cite);
	return { parts, citations: [...citations.values()] };
}
