// Fixed public terms, shared by analytics, the production probe and the response cache.
// Match the entire expression. Prefixes, arbitrary text and custom filters stay private.
export const searchCases = [
	{ q: 'shorter', type: 'article', target: '/shorter' },
	{ q: 'learn in public', target: '/learn-in-public' },
	{ q: 'svelte' },
	{ q: 'ai engineer' },
	{ q: 'games', target: '/games' },
	{ q: 'react' },
	{ q: 'coding career' },
	{ q: 'react', type: 'podcast' },
	{ q: 'age of empires', target: '/games' },
	{ q: 'swyx' },
	{ q: 'shorter', target: '/shorter' },
	{ q: 'learn in public', type: 'article', target: '/learn-in-public' },
	{ q: '"learn in public"', target: '/learn-in-public' },
	{ q: 'high value games', target: '/games' },
	{ q: 'sveltekit' },
	{ q: 'learn in public', type: 'podcast' },
	{ q: 'ai engineering' },
	{ q: 'learning in public' },
	{ q: 'writing' },
	{ q: 'about' },
	{ q: 'talks' },
	{ q: 'investing' },
	{ q: 'podcasts' },
	{ q: 'portfolio' },
	{ q: 'coding' },
	{ q: 'typescript' },
	{ q: 'career' },
	{ q: 'ai' },
	{ q: 'llm' },
	{ q: 'agents' },
	{ q: 'context engineering' }
];
/** @param {{q:string, type?:string}} item */
export const caseName = ({ q, type }) => (type && type !== 'all' ? q + ' type:' + type : q);
const names = new Set(searchCases.map(caseName));
/** @param {{q:string,type?:string,year?:string,tag?:string,source?:string,after?:string,before?:string}} query */
export function publicSearchName({ q, type, year, tag, source, after, before }) {
	if (year || tag || source || after || before) return 'other';
	const name = caseName({ q: q.trim().toLowerCase(), type });
	return names.has(name) ? name : 'other';
}

// Popularity may discover exact public article and tag lookups outside the
// benchmark. Return only fixed labels or a canonical catalog key. A prefix,
// sentence, private note, pasted URL or the remaining text never leaves the browser.
/** @typedef {{title:string,url:string,type:string,tags:string[]}} PublicEntry */
/** @param {PublicEntry} entry */
function articleKey(entry) {
	const [url] = entry.url.split('#');
	return entry.type === 'article' && /^\/[a-z0-9][a-z0-9-]{1,79}$/.test(url) ? url.slice(1) : '';
}
/** @param {Parameters<typeof publicSearchName>[0]} query @param {PublicEntry[]} items */
export function readerGroup(query, items) {
	const known = publicSearchName(query);
	if (known !== 'other') return known;
	const { q, year, tag, source, after, before, type } = query;
	if (year || tag || source || after || before || (type && type !== 'all' && type !== 'article'))
		return 'other';
	const needle = q.trim().toLowerCase();
	if (needle.length < 2 || needle.length > 100) return 'other';
	const key = needle.replaceAll(' ', '-');
	for (const item of items) {
		const slug = articleKey(item);
		if (slug && (slug === key || item.title.toLowerCase() === needle)) return 'writing:' + slug;
	}
	for (const item of items) {
		const topic = item.tags.find((t) => t === needle && /^[a-z][a-z0-9 .+#-]{1,39}$/.test(t));
		if (topic) return 'topic:' + topic;
	}
	return 'other';
}

// Always re-derive the public label at ingestion. Never trust an arbitrary
// client string that happens to have the correct prefix.
/** @param {string} label @param {PublicEntry[]} items */
export function verifiedGroup(label, items) {
	for (const item of items) {
		const slug = articleKey(item);
		if (slug && 'writing:' + slug === label) return 'writing:' + slug;
		for (const tag of item.tags)
			if ('topic:' + tag === label && /^[a-z][a-z0-9 .+#-]{1,39}$/.test(tag)) return 'topic:' + tag;
	}
	return 'other';
}
