// Common function words should not turn a natural question into a broad typo
// search or move an excerpt away from its meaningful matching words.
export const SEARCH_STOP_WORDS = new Set(
	'a an and are as at be by can do does for from how i in is it my of on or our should that the their this to was we what when where which who why will with you your'.split(
		' '
	)
);
/** @param {string} query */
export function searchTerms(query) {
	const terms = query.trim().split(/\s+/).filter(Boolean);
	const meaningful = terms.filter((term) => !SEARCH_STOP_WORDS.has(term.toLowerCase()));
	return meaningful.length ? meaningful : terms;
}

// The same boundaries apply to metadata, the body index and excerpts. A dot
// between digits binds a version, not the end of a sentence. Split product
// prefixes (GPT-6.3) to make version-first and word-first searches equivalent.
/** @param {string} normalized @returns {string[]} */
export function searchWords(normalized) {
	const words =
		normalized.match(
			/(?<![\p{L}\p{N}])(?:[\p{L}\p{N}]+(?:\+\+|#)|\.net)(?![\p{L}\p{N}])|(?<!\d)v?\d+(?:\.\d+)+|[\p{L}\p{N}]+/gu
		) ?? [];
	// v0.1 and 0.1 refer to the same version, including a patch release.
	return words.map((word) => (/^v\d+\./.test(word) ? word.slice(1) : word));
}

/** @param {string} term */
export const specificTerm = (term) => /[.+#]/u.test(term);

/** @param {string} text */
export function identifiers(text) {
	return searchWords(text).filter(specificTerm);
}

// A trailing full stop is punctuation. Another dotted digit is a patch release.
/** @param {string} term */
export function highlightTerm(term) {
	const escaped = term.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&');
	if (/^\d+(?:\.\d+)+$/.test(term)) return '(?<!\\d|\\d\\.)v?' + escaped + '(?!\\d|\\.\\d)';
	return specificTerm(term) ? '(?<![\\p{L}\\p{N}])' + escaped + '(?![\\p{L}\\p{N}])' : escaped;
}

/** @param {string[]} words @param {string[]} terms */
export function matchesWords(words, terms) {
	return terms.every((term) =>
		specificTerm(term) ? words.includes(term) : words.some((word) => word.startsWith(term))
	);
}

/** Prefer writing on this site when a release title is syndicated in multiple formats.
 * @param {string} url @param {string} title @param {string[]} terms */
export function releaseRank(url, title, terms) {
	if (!matchesWords(searchWords(title), terms)) return 2;
	return Number(!url.startsWith('/'));
}
