import { expect, test } from '@playwright/test';
const entry = /\/_app\/immutable\/entry\/(?:start|app)\.[^/]+\.js$/;

test('one shortcut before the entry finishes opens search on hydration', async ({ page }) => {
	const { promise: gate, resolve: resume } = Promise.withResolvers();
	await page.route(/\/start\.[^/]+\.js$/, async (route) => {
		await gate;
		await route.continue();
	});
	await page.goto('/', { waitUntil: 'commit' });
	await expect(page.locator('main')).toBeAttached();
	await page.keyboard.press('Control+k');
	await expect(page.locator('html')).toHaveAttribute('data-pending-search', '');
	resume(undefined);
	await expect(page.locator('#site-search')).toBeFocused();
	await expect(page.locator('html')).not.toHaveAttribute('data-pending-search', '');
	await page.keyboard.press('Escape');
	await expect(page.locator('#site-search')).toHaveCount(0);
});

for (const persistent of [false, true]) {
	test(
		'stale entry ' +
			(persistent
				? 'leaves the SSR article after one retry'
				: 'reloads once and hydrates the article'),
		async ({ page }) => {
			let loads = 0;
			let failures = 0;
			page.on('request', (r) => {
				if (r.isNavigationRequest() && r.resourceType() === 'document') loads++;
			});
			await page.route(persistent ? /\/start\.[^/]+\.js$/ : /\/app\.[^/]+\.js$/, (route) => {
				if (persistent || !failures) {
					failures++;
					return route.fulfill({ status: 404, contentType: 'text/html', body: 'missing build' });
				}
				return route.continue();
			});
			await page.goto('/america250', { waitUntil: 'commit' });
			await expect.poll(() => loads).toBe(2);
			if (persistent) {
				await expect.poll(() => failures).toBe(2);
				await page.waitForLoadState('load');
				await expect(page.locator('article').first()).toBeVisible();
				await expect(page.getByRole('button', { name: 'Live reader settings' })).toHaveCount(0);
				await expect(page.locator('html')).not.toHaveAttribute('data-search-ready', '');
			} else {
				await expect(page.locator('html')).toHaveAttribute('data-search-ready', '');
				const settings = page.getByRole('button', { name: 'Live reader settings' });
				await settings.click();
				await expect(settings).toHaveAttribute('aria-expanded', 'true');
			}
			expect(loads).toBe(2);
		}
	);
}

for (const javaScriptEnabled of [true, false]) {
	test(
		'newsletter makes a single same-tab POST with popups blocked, JS ' + javaScriptEnabled,
		async ({ browser, baseURL }) => {
			const context = await browser.newContext({
				baseURL,
				javaScriptEnabled,
				viewport: { width: 375, height: 700 }
			});
			try {
				await context.addInitScript(() => {
					window.open = () => null;
				});
				/** @type {{method:string,email:string|null}[]} */
				const posts = [];
				await context.route('https://buttondown.com/**', (route) => {
					posts.push({
						method: route.request().method(),
						email: new URLSearchParams(route.request().postData() ?? '').get('email')
					});
					return route.fulfill({ contentType: 'text/html', body: 'Check inbox' });
				});
				const page = await context.newPage();
				await page.goto('/subscribe');
				const form = page.locator('#newsletter form').first();
				await expect(form).toHaveAttribute(
					'action',
					'https://buttondown.com/api/emails/embed-subscribe/swyx'
				);
				await form.locator('button').click();
				expect(posts).toEqual([]);
				await form.locator('input[name=email]').fill('focus@example.test');
				await form.locator('button').click();
				await expect(page.getByText('Check inbox')).toBeVisible();
				expect(posts).toEqual([{ method: 'POST', email: 'focus@example.test' }]);
				expect(context.pages()).toHaveLength(1);
			} finally {
				await context.close();
			}
		}
	);
}

test('a missing hashed entry cannot poison the browser cache', async ({ page, request }) => {
	const path = '/_app/immutable/entry/app.retired.js';
	const missing = await request.get(path);
	expect(missing.status()).toBe(404);
	expect(missing.headers()['cache-control']).toContain('no-store');
	/** @type {import("@playwright/test").Response[]} */
	const entries = [];
	page.on('response', (res) => {
		if (entry.test(res.url())) entries.push(res);
	});
	await page.goto('/america250');
	await expect(page.locator('html')).toHaveAttribute('data-search-ready', '');
	expect(entries).toHaveLength(2);
	for (const res of entries) expect(res.headers()['cache-control']).toContain('immutable');
});
