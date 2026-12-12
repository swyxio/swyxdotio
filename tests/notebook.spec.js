import { test, expect } from '@playwright/test';
import { FEATURED_ESSAYS } from '../src/lib/featured-essays.js';

const base = process.env.READING_TEST_BASE_URL || 'http://127.0.0.1:4173';
test.beforeEach(async ({ page }) => {
	await page.route('**/*', (route) => {
		const request = route.request();
		const url = new URL(request.url());
		if (
			url.origin !== base ||
			request.method() !== 'GET' ||
			/^\/(api\/(?!ideas\/|latestPosts)|cdn-cgi\/)/.test(url.pathname)
		)
			return route.abort();
		return route.continue();
	});
	await page.routeWebSocket(/.*/, (socket) => socket.close());
});

test('each row is a real link and focus previews the passage without loading articles', async ({
	page
}) => {
	/** @type {string[]} */
	const data = [];
	page.on('request', (request) => {
		if (request.url().includes('/api/ideas/')) data.push(request.url());
	});
	await page.goto(base);
	await expect(page.locator('button.flip-card')).toBeVisible();
	const rows = page.locator('.notebook-index li a');
	await expect(rows).toHaveCount(FEATURED_ESSAYS.length);
	expect(
		await rows.evaluateAll((links) =>
			links.map((link) => (link instanceof HTMLAnchorElement ? link.href : null))
		)
	).toEqual(FEATURED_ESSAYS.map((e) => new URL(e.href, base).href));
	await rows.nth(1).hover();
	await expect(page.locator('.proof h3')).toHaveText(FEATURED_ESSAYS[1].title);
	await page.mouse.move(0, 0);
	for (const [i, essay] of FEATURED_ESSAYS.entries()) {
		await rows.nth(i).focus();
		await expect(page.locator('.proof h3')).toHaveText(essay.title);
		await expect(page.locator('.passage q')).toHaveText(essay.quote);
	}
	expect(data).toEqual([]);
	await rows.nth(1).focus();
	await page.locator('.passage').click();
	await expect(page).toHaveURL(base + '/create-luck#notebook-note');
	await expect(page.locator('#notebook-note')).toBeInViewport();
	await expect(page.locator('.notebook-aside')).toHaveText(FEATURED_ESSAYS[1].note);
	await page.goBack();
	await expect(rows.nth(1)).toHaveClass(/chosen/);
	await expect(rows.nth(1)).toBeInViewport();
});

test.describe('one-tap phone reading', () => {
	test.use({
		viewport: { width: 390, height: 844 },
		isMobile: true,
		hasTouch: true
	});
	test('opens on the first tap, finds the line, and keeps the list on Back', async ({ page }) => {
		await page.emulateMedia({ reducedMotion: 'reduce' });
		/** @type {string[]} */
		const images = [];
		page.on('request', (request) => {
			if (request.resourceType() === 'image') images.push(request.url());
		});
		await page.goto(base);
		await expect(page.locator('button.flip-card')).toBeVisible();
		await expect(page.locator('.proof')).toBeHidden();
		const row = page.locator('.essay-card').nth(4);
		await row.scrollIntoViewIfNeeded();
		expect(images.filter((url) => /\/literary\/[^/]+-vignette.webp/.test(url))).toEqual([]);
		expect(images.some((url) => url.endsWith('two-cities-small.webp'))).toBe(true);
		await row.tap();
		await expect(page).toHaveURL(base + '/js-third-age');
		await page.locator('.find-line').tap();
		await expect(page.locator('#notebook-note')).toHaveText(FEATURED_ESSAYS[4].quote);
		await expect(page.locator('#notebook-note')).toBeInViewport();
		await page.goBack();
		await page.goBack();
		await expect(row).toBeInViewport();
	});
});

test('the postcard and archive letter work with keyboard controls', async ({ page }) => {
	await page.goto(base);
	const flip = page.locator('button.flip-card');
	await page.locator('.city-book').click();
	await expect(page.locator('.plane')).toBeAttached();
	await flip.press('Enter');
	await expect(page.locator('.guide-link')).toBeVisible();
	await expect(page.locator('.guide-link')).toHaveAttribute('href', /\/sg-guide$/);
	await flip.press('Space');
	await expect(page.locator('.city-book')).toBeVisible();
	await page.locator('summary:has(.open)').press('Enter');
	await expect(page.locator('.letter h3')).toHaveText('The Upload');
	await page.getByRole('button', { name: 'Another letter' }).press('Enter');
	await expect(page.locator('.letter a')).toHaveAttribute('href', /\/part-time-creator-manifesto$/);
});

test('the first essay and its passage work without hydration', async ({ browser }) => {
	const page = await browser.newPage({ javaScriptEnabled: false });
	try {
		await page.goto(base);
		await page.locator('.passage').click();
		await expect(page.locator('#notebook-note')).toHaveText(FEATURED_ESSAYS[0].quote);
		await expect(page.locator('#notebook-note')).toBeInViewport();
	} finally {
		await page.close();
	}
});
