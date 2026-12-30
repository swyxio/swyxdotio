// Build a replayable, public-only snapshot with the same loaders as /search.
// No Worker bindings, embedding calls or model credentials are needed.
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'vite';

const vite = await createServer({
	server: { middlewareMode: true, watch: null },
	optimizeDeps: { noDiscovery: true, include: [] },
	appType: 'custom'
});
try {
	const { listAllContent } = await vite.ssrLoadModule('/src/lib/list-all-content.js');
	const items = (await listAllContent(fetch)).filter((item) => !item.isPrivate);
	if (!items.some((item) => item.content)) throw new Error('No public writing found');
	// Omit frontmatter, account metadata and other fields the index never reads.
	const snapshot = JSON.stringify(items, [
		'title',
		'category',
		'slug',
		'date',
		'canonical',
		'url',
		'content',
		'description',
		'desc',
		'decscription',
		'subtitle',
		'tags',
		'categories',
		'instances',
		'video',
		'venue',
		'venues'
	]);
	await mkdir('.search-cache', { recursive: true });
	await writeFile('.search-cache/search-catalog.json', snapshot);
	console.log(
		items.length,
		'public items, SHA-256',
		createHash('sha256').update(snapshot).digest('hex')
	);
} finally {
	await vite.close();
}
