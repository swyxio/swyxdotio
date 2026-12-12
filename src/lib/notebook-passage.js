/** @typedef {{ start: number, end: number, aside: number }} Passage */

/** @param {string} text */
function escapeText(text) {
	return text
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll("'", '&#39;')
		.replaceAll('"', '&quot;');
}

/**
 * Locate exactly one quote in ordinary prose. Resolve against the current
 * rendered HTML, so edits above it cannot move a highlight to the wrong line.
 * @param {import('parse5').DefaultTreeAdapterTypes.DocumentFragment} document
 * @param {string} html
 * @param {string} quote
 * @returns {Passage | undefined}
 */
export function locatePassage(document, html, quote) {
	/** @type {import('parse5').DefaultTreeAdapterTypes.Node[]} */
	const nodes = [document];
	let match;
	while (nodes.length) {
		const node = nodes.pop();
		if (!node) break;
		if ('tagName' in node && node.attrs.some((a) => a.name === 'id' && a.value === 'notebook-note'))
			return;
		if ('childNodes' in node) nodes.push(...node.childNodes);
		if (!('value' in node) || !node.value.includes(quote) || !node.sourceCodeLocation) continue;
		let parent = node.parentNode;
		while (parent && 'tagName' in parent && ['strong', 'em', 'i', 'b'].includes(parent.tagName))
			parent = parent.parentNode;
		if (!parent || !('tagName' in parent) || !['p', 'li'].includes(parent.tagName)) continue;
		if (match || node.value.indexOf(quote) !== node.value.lastIndexOf(quote)) return;
		const { startOffset, endOffset } = node.sourceCodeLocation;
		const aside = parent.sourceCodeLocation?.endTag?.startOffset;
		if (aside == null || aside < endOffset) return;
		const source = html.slice(startOffset, endOffset);
		const literal = source.includes(quote) ? quote : escapeText(quote);
		const offset = source.indexOf(literal);
		if (offset < 0) return;
		const start = startOffset + offset;
		match = { start, end: start + literal.length, aside };
	}
	return match;
}

/**
 * Keep the article API's HTML intact. Only the reading page adds marginalia.
 * @param {string} html
 * @param {Passage} passage
 * @param {string} note
 */
export function markPassage(html, { start, end, aside }, note) {
	return (
		html.slice(0, start) +
		'<mark id="notebook-note" tabindex="-1">' +
		html.slice(start, end) +
		'</mark>' +
		html.slice(end, aside) +
		'<span role="note" class="notebook-aside">' +
		escapeText(note) +
		'</span>' +
		html.slice(aside)
	);
}
