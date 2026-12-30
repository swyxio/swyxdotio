import assert from 'node:assert/strict';
import test from 'node:test';

import { buildSitemap, PUBLIC_PAGE_PATHS } from '../src/lib/sitemap.js';

test('sitemap emits every public page using the apex canonical host', () => {
	const xml = buildSitemap([]);
	for (const path of PUBLIC_PAGE_PATHS) {
		assert.match(xml, new RegExp(`<loc>https://swyx\\.io${path}</loc>`));
	}
	assert.match(xml, /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);
	assert.doesNotMatch(xml, /www\.swyx\.io|changefreq|priority/);
	assert.doesNotMatch(xml, /<loc>https:\/\/swyx\.io\/(?:box|draw)<\/loc>/);
});

test('sitemap adds article lastmod and excludes private and externally canonical posts', () => {
	const xml = buildSitemap([
		{
			title: 'Public',
			slug: 'public',
			category: 'essay',
			date: new Date('2020-01-01T00:00:00.000Z'),
			ghMetadata: { updated_at: new Date('2026-07-17T12:34:56.000Z') }
		},
		{
			title: 'Private',
			slug: 'private',
			category: 'note',
			date: new Date(),
			isPrivate: true
		},
		{
			title: 'External canonical',
			slug: 'external',
			category: 'note',
			date: new Date(),
			canonical: 'https://example.com/original'
		}
	]);

	assert.match(xml, /<loc>https:\/\/swyx\.io\/public<\/loc>/);
	assert.match(xml, /<lastmod>2026-07-17T12:34:56\.000Z<\/lastmod>/);
	assert.doesNotMatch(xml, /\/private|\/external|example\.com/);
});

test('sitemap normalizes internal legacy www canonicals to the apex host', () => {
	const xml = buildSitemap([
		{
			title: 'Legacy canonical',
			slug: 'legacy',
			category: 'note',
			date: new Date('2020-01-01T00:00:00.000Z'),
			canonical: 'https://www.swyx.io/preferred-path?old=1#section'
		}
	]);

	assert.match(xml, /<loc>https:\/\/swyx\.io\/preferred-path<\/loc>/);
	assert.doesNotMatch(xml, /<loc>https:\/\/www\.|old=1|#section/);
});

test('sitemap removes trailing article slashes so canonical entries never redirect', () => {
	const xml = buildSitemap([
		{
			title: 'Legacy trailing slash',
			slug: 'new-mac-setup',
			category: 'note',
			date: new Date('2020-01-01T00:00:00.000Z'),
			canonical: 'https://www.swyx.io/new-mac-setup/'
		}
	]);

	assert.match(xml, /<loc>https:\/\/swyx\.io\/new-mac-setup<\/loc>/);
	assert.doesNotMatch(xml, /new-mac-setup\/<\/loc>/);
});

import { parseSearchRedirects } from '../src/lib/redirects.js';
import { readFileSync } from 'node:fs';
test('legacy writing URLs resolve to articles and retired talk redirects stay out', () => {
	const paths = parseSearchRedirects(
		readFileSync(new URL('../_redirects', import.meta.url), 'utf8')
	);
	const post = { title: 'Test', date: new Date(), category: 'note' };
	const body = buildSitemap(
		[
			{ ...post, slug: 'shoe-dog', canonical: 'http://www.swyx.io/writing/shoe-dog/' },
			{ ...post, slug: 'reactrally', canonical: 'https://www.swyx.io/ReactRally' }
		],
		[],
		paths
	);
	assert.ok(body.includes('https://swyx.io/shoe-dog</loc>'));
	assert.doesNotMatch(body, /writing|rally|ideas/i);
});
