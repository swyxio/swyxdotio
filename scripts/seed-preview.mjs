// A small, offline publication for the browser suites. Local Wrangler state only.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import {
	CONTENT_CACHE_GENERATION_KEY,
	CONTENT_MANIFEST_KEY,
	encodeContentManifest
} from '../src/lib/content-manifest.js';
import { FEATURED_ESSAYS } from '../src/lib/featured-essays.js';

const paragraph = 'A public example for reading, scrolling and sharing in the local preview. ';
const sections = [
	'Pretraining: My First America Run 2007-2010',
	...Array.from({ length: 12 }, (_, i) => 'Chapter ' + (i + 1)),
	'A Parting Thought'
]
	.map((heading) => '## ' + heading + '\n\n' + (paragraph.repeat(3) + '\n\n').repeat(5))
	.join('\n');
function post(slug, title, content, tags = [], year = 2024) {
	return {
		type: 'blog',
		slug,
		title,
		content,
		tags,
		category: 'essay',
		frontmatter: { slug },
		description: title,
		date: new Date(Date.UTC(year, 0, 1)),
		readingTime: '2 min read'
	};
}
const posts = [
	post('america250', 'What America has meant to me', sections),
	post('shorter', 'A game, only shorter', 'A shorter game.'),
	post('games', 'Games', 'Age of Empires. Some high value games.'),
	post(
		'ai-landscape',
		'Software 3.0 and the AI Engineer Landscape (talk notes & slides)',
		'AI engineering.'
	),
	post('aie-singapore-the-agentic-nation', 'AIE Singapore', 'A short article.'),
	post('pypi-403', 'PyPI 403', 'A code sample.\n\n```\n' + 'sample '.repeat(30) + '\n```'),
	post('new-mac-setup-2024', 'My 2024 New Mac Setup', 'Local article preview.'),
	...FEATURED_ESSAYS.filter(({ href }) => href.startsWith('/')).map(({ href, title, quote }) =>
		post(
			href.slice(1),
			title,
			'## Learning\n\n' + quote + '\n\n' + sections,
			['learn in public'],
			2018
		)
	),
	// Enough matches for page two, with stable years and distinct article URLs.
	...Array.from({ length: 24 }, (_, i) =>
		post(
			'react-example-' + i,
			'Learning React ' + i,
			'Learning React in public.',
			['react'],
			2000 + i
		)
	)
];
const generation = new Date().toISOString();
const dir = '.wrangler/preview';
mkdirSync(dir, { recursive: true });
const file = dir + '/manifest.json';
writeFileSync(
	file,
	JSON.stringify([
		{ key: CONTENT_MANIFEST_KEY, value: encodeContentManifest(posts, generation) },
		{ key: CONTENT_CACHE_GENERATION_KEY, value: generation }
	])
);
execFileSync(
	'wrangler',
	['kv', 'bulk', 'put', file, '--binding', 'CONTENT_MANIFEST', '--local', '--persist-to', dir],
	{ stdio: 'inherit' }
);

// Keep the presence Worker's local owner setup, even with the test defaults.
// An explicit --env-file disables auto-discovery. A missing file also prevents
// Wrangler's Node launcher from starting, so only pass an existing override.
if (process.argv[2] === '--presence') {
	execFileSync(
		'wrangler',
		[
			'dev',
			'-c',
			'wrangler.toml',
			'-c',
			'wrangler.presence.toml',
			'--local',
			'--persist-to',
			dir,
			'--env-file',
			'tests/fixtures/draw.dev.vars',
			...(existsSync('.dev.vars') ? ['--env-file', '.dev.vars'] : []),
			...process.argv.slice(3)
		],
		{ stdio: 'inherit' }
	);
}
