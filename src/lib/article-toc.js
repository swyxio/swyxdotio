import { parseFragment } from 'parse5';
import { locatePassage } from './notebook-passage.js';

/**
 * Parse the article once. Only featured articles need source locations.
 * @param {string} html
 * @param {string} [quote]
 */
export function articleFeatures(html, quote) {
	const document = parseFragment(html, { sourceCodeLocationInfo: Boolean(quote) });
	return {
		hasSections: hasArticleSections(document),
		passage: quote ? locatePassage(document, html, quote) : undefined
	};
}

/**
 * Check the rendered article body for a TOC heading before sending the page.
 * Use the same heading and ignore rules as the client-side TOC. The article's
 * title is a separate heading, so one matching body heading is enough.
 * @param {import('parse5').DefaultTreeAdapterTypes.DocumentFragment} document
 */
function hasArticleSections(document) {
	/** @type {import('parse5').DefaultTreeAdapterTypes.Node[]} */
	const nodes = [document];
	while (nodes.length) {
		const node = nodes.pop();
		if (!node) break;
		if ('tagName' in node && /^h[123]$/.test(node.tagName)) {
			const id = node.attrs.find((attribute) => attribute.name === 'id')?.value;
			if (
				id !== 'table-of-contents' &&
				!node.attrs.some((attribute) => attribute.name === 'data-toc-ignore')
			) {
				return true;
			}
		}
		if ('childNodes' in node) nodes.push(...node.childNodes);
	}
	return false;
}
