/** @param {string} source @returns {[string,string][]} */
export function parseSearchRedirects(source) {
	return source
		.split(/\r?\n/)
		.filter((line) => line.trim() && !line.trim().startsWith('#'))
		.map((line) => line.trim().split(/\s+/))
		.filter((parts) => parts.length >= 3 && /^30[1278]$/.test(parts[2]))
		.map((parts) => [parts[0], parts[1]]);
}
/** @param {string} url @param {[string,string][]} rules */
export function resolveSearchRedirect(url, rules) {
	const seen = new Set();
	for (let hop = 0; hop < 5 && !seen.has(url); hop++) {
		seen.add(url);
		const path = new URL(url, 'https://swyx.io').pathname;
		const rule = rules.find(([source]) =>
			source.endsWith('*') ? path.startsWith(source.slice(0, -1)) : path === source
		);
		if (!rule) break;
		const [source, destination] = rule;
		url = destination.replaceAll(
			':splat',
			source.endsWith('*') ? path.slice(source.length - 1) : ''
		);
		if (!url.startsWith('/')) break;
	}
	return url;
}
