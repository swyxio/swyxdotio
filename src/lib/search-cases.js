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
