import test from 'node:test';
import { readFileSync } from 'node:fs';
import { renderNotebookTemplate } from '../src/lib/og/template.js';
import { getArticleCard } from '../src/lib/og/cards.js';
import assert from 'node:assert/strict';
import { fetchCardImage } from '../src/lib/og/images.js';

const attachment =
	'https://github.com/user-attachments/assets/01234567-0000-1111-2222-123456789abc';

test('a slow GitHub upload reaches the card template with both edges visible', async () => {
	// Use an existing 1200 × 628 landscape cover.
	const png = readFileSync(new URL('../static/og_image/writing.png', import.meta.url));
	let calls = 0;
	const image = await fetchCardImage(attachment, async (_url, { signal }) => {
		calls++;
		await new Promise((resolve, reject) => {
			const timer = setTimeout(resolve, 3200);
			signal.addEventListener(
				'abort',
				() => {
					clearTimeout(timer);
					reject(new Error('timeout'));
				},
				{ once: true }
			);
		});
		return new Response(png, { headers: { 'content-type': 'image/png' } });
	});
	assert.equal(calls, 1);
	const card = getArticleCard({ title: 'Demo', slug: 'demo' }, image);
	const html = renderNotebookTemplate(card, '');
	assert.match(html, /object-fit:contain/);
	assert.equal(image, 'data:image/png;base64,' + png.toString('base64'));
});
