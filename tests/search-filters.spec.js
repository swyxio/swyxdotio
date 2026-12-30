import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
	await page.goto('/search');
	await expect(page.locator('#notebook-search input[type=hidden][name=q]')).toBeAttached();
});

test('dialog completes keywords and values, then hands navigation back to results', async ({
	page
}) => {
	await page.keyboard.press('Control+k');
	const field = page.locator('#site-search');
	const options = page.getByRole('listbox', { name: 'Search filters' });
	await expect(field).toBeFocused();
	await field.pressSequentially('react ty');
	await expect(options).toContainText('type:');
	await field.press('Tab');
	await expect(field).toHaveValue('react type:');
	await field.press('ArrowUp');
	await field.press('Enter');
	await expect(field).toHaveValue('react type:podcast ');
	await expect(options).toBeHidden();
	await expect(page.getByRole('button', { name: 'Podcasts', exact: true })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await expect(page.locator('.search-result').first()).toContainText('podcast');
	await field.press('ArrowDown');
	await expect(field).toHaveAttribute('aria-activedescendant', 'site-search-option-1');
	await field.pressSequentially('year:201');
	await options.getByText('year:2019').click();
	await expect(field).toBeFocused();
	await expect(page.locator('.all-results')).toHaveAttribute(
		'href',
		'/search?q=react&type=podcast&year=2019'
	);
	await page.locator('.all-results').click();
	await expect(page.locator('#full-search')).toHaveValue('react type:podcast year:2019');
	await expect(page.locator('.complete-results li').first()).toContainText('podcast · 2019');
});

test('dropdowns, typed filters, form submission and browser history agree', async ({ page }) => {
	const field = page.locator('#full-search');
	await field.fill('react type:talk year:2019');
	await expect(page.locator('select[name=type]')).toHaveValue('talk');
	await page.locator('select[name=type]').selectOption('podcast');
	await expect(field).toHaveValue('react type:podcast year:2019');
	await page.locator('select[name=year]').selectOption('');
	await expect(field).toHaveValue('react type:podcast');
	await field.press('Enter');
	await expect(page).toHaveURL(/q=react&type=podcast/);
	await field.fill('tag:react source:reactpodcast.com');
	await field.press('Enter');
	await expect(page).toHaveURL(/tag=react&source=reactpodcast.com/);
	await expect(page.locator('select[name=source]')).toHaveValue('reactpodcast.com');
	await page.goBack();
	await expect(field).toHaveValue('react type:podcast');
	await page.goForward();
	await expect(field).toHaveValue('tag:react source:reactpodcast.com');
});

test('bad filters stay editable, Escape dismisses the list first and composition is safe', async ({
	page
}) => {
	await page.keyboard.press('Control+k');
	const field = page.locator('#site-search');
	await page.getByRole('button', { name: 'Talks', exact: true }).click();
	await field.pressSequentially('react');
	await expect(field).toHaveValue('type:talk react');
	await field.fill('type:madeup');
	await expect(field).toHaveAttribute('aria-invalid', 'true');
	await expect(page.locator('#site-search-error')).toContainText('Unknown type');
	await field.press('Enter');
	await expect(field).toBeFocused();
	await field.fill('type:');
	await field.dispatchEvent('compositionstart');
	await expect(page.locator('#site-search-filters')).toBeHidden();
	await field.press('Enter');
	await expect(field).toHaveValue('type:');
	await field.dispatchEvent('compositionend');
	await expect(page.locator('#site-search-filters')).toBeVisible();
	await field.press('Escape');
	await expect(page.locator('#site-search-filters')).toBeHidden();
	await expect(field).toHaveValue('type:');
	await field.press('Escape');
	await expect(page.locator('dialog.search-dialog')).toBeHidden();
});

test('native highlights track valid and invalid tokens across edits and dialog cleanup', async ({
	page
}) => {
	test.skip(
		!(await page.evaluate(() => 'createValueRange' in HTMLInputElement.prototype)),
		'OpaqueRange unavailable'
	);
	const field = page.locator('#full-search');
	await field.fill('AI type:talk year:bad');
	const ranges = () =>
		page.evaluate(() =>
			['full-search-valid', 'full-search-invalid'].map((name) =>
				[...(CSS.highlights.get(name) ?? [])].map((range) => [range.startOffset, range.endOffset])
			)
		);
	await expect.poll(ranges).toEqual([[[3, 12]], [[13, 21]]]);
	await page.locator('h1').click();
	await page.keyboard.press('Control+k');
	await page.locator('#site-search').fill('type:page');
	await page.locator('#site-search').press('Escape');
	await expect.poll(() => page.evaluate(() => CSS.highlights.has('site-search-valid'))).toBe(false);
	await expect.poll(ranges).toEqual([[[3, 12]], [[13, 21]]]);
	await field.fill('');
	await expect.poll(ranges).toEqual([[], []]);
});

test.describe('narrow touch search', () => {
	test.use({ viewport: { width: 375, height: 580 }, hasTouch: true });
	test('filter-only search and touch completion keep focus and fit the viewport', async ({
		page
	}) => {
		await page.keyboard.press('Control+k');
		const field = page.locator('#site-search');
		await field.fill('tag:"learn in');
		const option = page.getByText('tag:"learn in public"', { exact: true });
		await expect(option).toBeInViewport({ ratio: 1 });
		await option.tap();
		await expect(field).toBeFocused();
		await expect(field).toHaveValue('tag:"learn in public" ');
		await expect(page.locator('.search-result').first()).toBeVisible();
		await expect(page.locator('.all-results')).toHaveAttribute(
			'href',
			'/search?q=&tag=learn+in+public'
		);
		await expect(page.locator('dialog .close')).toBeInViewport();
	});
});

test('empty shortcuts, live counts and date operators work on both surfaces', async ({ page }) => {
	const field = page.locator('#full-search');
	await page.getByRole('button', { name: 'react type:podcast', exact: true }).click();
	await expect(field).toBeFocused();
	await expect(field).toHaveValue('react type:podcast');
	await field.pressSequentially(' year:');
	const choices = page.locator('#full-search-filters');
	await expect(choices.locator('.count').first()).toBeVisible();
	const counts = (await choices.locator('.count').allTextContents()).map(Number);
	expect(counts[0]).toBeGreaterThan(0);
	expect(counts).toEqual([...counts].sort((a, b) => b - a));
	await field.fill('react type:podcast after:2018 before:2020');
	await field.press('Enter');
	await expect(page).toHaveURL(/after=2018&before=2020/);
	await expect(page.locator('.complete-results li').first()).toContainText('2019');
	await expect(page.getByRole('button', { name: /Ask a question/ })).toBeDisabled();
	await page.locator('h1').click();
	await page.keyboard.press('Control+k');
	const dialog = page.locator('dialog.search-dialog');
	await dialog.getByRole('button', { name: 'source:', exact: true }).click();
	await expect(dialog.locator('input')).toBeFocused();
	await expect(dialog.locator('.count').first()).toBeVisible();
	await dialog.locator('input').fill('');
	await dialog.getByRole('button', { name: '"learn in public"', exact: true }).click();
	await expect(dialog.locator('input')).toHaveValue('"learn in public"');
	await expect(dialog.locator('.search-result').first()).toBeVisible();
});

for (const width of [375, 1200]) {
	test(`assistant citations group sections and clear on edits at ${width}px`, async ({ page }) => {
		await page.setViewportSize({ width, height: 780 });
		const field = page.locator('#full-search');
		const sources = [
			{
				id: 1,
				title: 'Essay',
				url: '/essay#one',
				section: 'One',
				preview: 'First supporting passage.'
			},
			{ id: 2, title: 'Essay', url: '/essay#two', section: 'Two', preview: 'Another section.' },
			{
				id: 3,
				title: 'Essay',
				url: '/essay#one',
				section: 'One',
				preview: 'More <b>plain text</b>.'
			}
		];
		const events = [
			['sources', { sources }],
			['token', { text: 'Sources [1, ' }],
			['token', { text: '3] and more [2].' }],
			['done', { status: 'complete' }]
		];
		await page.route('**/api/search/ask', (route) =>
			route.fulfill({
				contentType: 'text/event-stream',
				body: events
					.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)
					.join('')
			})
		);
		const raw = '"learn in public" -crypto type:article after:2017';
		await field.fill(raw);
		const request = page.waitForRequest('**/api/search/ask');
		await page.getByRole('button', { name: /Ask a question/ }).click();
		expect((await request).postDataJSON()).toEqual({ q: raw });
		const panel = page.getByRole('region', { name: 'Ask the notebook' });
		await expect(panel.getByRole('link', { name: 'Source 1, Essay · One' })).toHaveAttribute(
			'href',
			'/essay#one'
		);
		await expect(panel.getByRole('link', { name: 'Source 2, Essay · Two' })).toHaveAttribute(
			'href',
			'/essay#two'
		);
		await expect(panel.locator('summary')).toHaveCount(2);
		const toggle = panel.locator('summary').first();
		await toggle.focus();
		await toggle.press('Enter');
		await expect(panel.getByText('First supporting passage.')).toBeHidden();
		await toggle.press('Enter');
		await expect(panel.getByText('First supporting passage.')).toBeVisible();
		await expect(panel.getByText('More <b>plain text</b>.')).toBeVisible();
		await expect(panel.getByRole('link', { name: 'Read Essay · One' })).toHaveAttribute(
			'href',
			'/essay#one'
		);
		expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
		if (width === 375) await page.getByRole('button', { name: /^Filters/ }).click();
		await page.locator('select[name=type]').selectOption('talk');
		await expect(panel).toHaveCount(0);
	});
}

for (const provisional of [true, false]) {
	test(`Streaming ${provisional ? 'weak' : 'strong'} keyword matches keeps source controls stable and Markdown inert`, async ({
		page
	}) => {
		await page.evaluate((provisional) => {
			const original = window.fetch;
			window.fetch = (input, init) => {
				if (String(input) !== '/api/search/ask') return original(input, init);
				return Promise.resolve(
					new Response(
						new ReadableStream({
							start(controller) {
								/** @param {string} event @param {unknown} data */
								const send = (event, data) =>
									controller.enqueue(
										new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
									);
								const first = {
									id: 1,
									title: 'Learning',
									section: 'Practice',
									url: '/learn',
									preview: 'Share a small working example.'
								};
								send('sources', { pending: true, provisional, sources: [first] });
								const second = {
									id: 2,
									title: 'Follow up',
									section: '',
									url: '/follow-up',
									preview: 'Ask for feedback.'
								};
								const sources = provisional
									? [
											{ ...second, id: 1 },
											{ ...first, id: 2 }
										]
									: [first, second];
								window.addEventListener('more-sources', () => send('sources', { sources }), {
									once: true
								});
								window.addEventListener(
									'first-citation',
									() => send('token', { text: 'Start [2].\n\n' }),
									{ once: true }
								);
								window.addEventListener(
									'finish-answer',
									() => {
										send('token', { text: '*   **Practice' });
										send('token', {
											text: ':** _share_ [1]\n*   [link](javascript:alert(1)) ![image](https://example.org/image)'
										});
										send('done', { status: 'complete' });
										controller.close();
									},
									{ once: true }
								);
							}
						}),
						{ headers: { 'content-type': 'text/event-stream' } }
					)
				);
			};
		}, provisional);
		await page.locator('#full-search').fill('How can I learn in public?');
		await page.getByRole('button', { name: /Ask a question/ }).click();
		const panel = page.getByRole('region', { name: 'Ask the notebook' });
		await expect(panel.getByText('Share a small working example.')).toBeVisible();
		await expect(panel.locator('.answer')).toHaveCount(0);
		const first = panel.locator('summary').filter({ hasText: 'Learning' });
		await expect(first).toContainText(provisional ? 'Keyword match' : '[1] Learning');
		if (provisional) await expect(first).not.toContainText('[1]');
		await expect(panel.locator('summary')).toHaveCount(1);
		await expect(panel.getByText('Looking for related passages…')).toBeVisible();
		await first.click();
		await page.evaluate(() => window.dispatchEvent(new Event('more-sources')));
		await expect(panel.locator('summary')).toContainText(
			provisional ? ['[1] Follow up', '[2] Learning'] : ['[1] Learning', '[2] Follow up']
		);
		await expect(first).toBeFocused();
		await expect(panel.getByText('Share a small working example.')).toBeHidden();
		await page.evaluate(() => window.dispatchEvent(new Event('first-citation')));
		await expect(panel.locator('.answer a')).toHaveText('[2]');
		await expect(first).toContainText(provisional ? '[2] Learning' : '[1] Learning');
		await expect(first).toBeFocused();
		await expect(panel.getByText('Share a small working example.')).toBeHidden();
		await expect(panel.getByText('Ask for feedback.')).toBeVisible();
		await page.evaluate(() => window.dispatchEvent(new Event('finish-answer')));
		await expect(panel.locator('.answer a')).toHaveText(['[2]', '[1]']);
		await expect(panel.getByText('Ask for feedback.')).toBeVisible();
		await expect(panel.getByText('Share a small working example.')).toBeHidden();
		await expect(panel.locator('.answer ul li')).toHaveCount(2);
		await expect(panel.locator('.answer strong')).toHaveText('Practice:');
		await expect(panel.locator('.answer em')).toHaveText('share');
		await expect(panel.locator('.answer a').last()).toHaveAttribute(
			'href',
			provisional ? '/follow-up' : '/learn'
		);
		await expect(panel.locator('.answer img')).toHaveCount(0);
		await expect(panel.locator('.answer')).not.toContainText('**');
	});
}

test('results keep a desktop filter column and compact, usable phone controls', async ({
	page
}) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.goto('/search?q=learning');
	const rows = page.locator('.complete-results li');
	const facets = page.locator('#search-facets');
	const toggle = page.locator('button.toggle');
	await expect(rows.nth(5)).toBeInViewport({ ratio: 1 });
	await expect(toggle).toBeHidden();
	const column = await facets.boundingBox();
	const first = await rows.first().boundingBox();
	if (!column || !first) throw new Error('Missing search column or first result');
	expect(column.x + column.width).toBeLessThan(first.x);
	await expect(page.locator('.complete-results mark').first()).toBeVisible();
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(rows.nth(3)).toBeInViewport({ ratio: 1 });
	await expect(facets).toBeHidden();
	await toggle.click();
	await expect(toggle).toHaveAttribute('aria-expanded', 'true');
	await page.locator('select[name=type]').selectOption('article');
	await expect(toggle).toContainText('Filters (1)');
	await page
		.locator('#notebook-search')
		.getByRole('button', { name: 'Search', exact: true })
		.click();
	await expect(page).toHaveURL(/q=learning&type=article/);
	await expect(facets).toBeHidden();
	await expect(rows.first()).toContainText('article');
	await expect(page.locator('#full-search')).toHaveValue('learning type:article');
	await expect(page.getByRole('button', { name: /Ask a question/ })).toBeEnabled();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	await page.locator('.pagination a').last().click();
	await expect(page).toHaveURL(/type=article.*page=2/);
	await page.goBack();
	await expect(page.locator('select[name=type]')).toHaveValue('article');
});

test('closing an answer returns focus to Ask without changing results', async ({ page }) => {
	await page.route('**/api/search/ask', (route) =>
		route.fulfill({
			contentType: 'text/event-stream',
			body: 'event: done\ndata: {"status":"empty"}\n\n'
		})
	);
	await page.goto('/search?q=learning');
	const ask = page.getByRole('button', { name: /Ask a question/ });
	const results = page.locator('.complete-results');
	const titles = await results.locator('a').allTextContents();
	await ask.click();
	await page
		.getByRole('region', { name: 'Ask the notebook' })
		.getByRole('button', { name: 'Close' })
		.click();
	await expect(ask).toBeFocused();
	await expect(page.locator('.assistant')).toHaveCount(0);
	expect(await results.locator('a').allTextContents()).toEqual(titles);
});
test('known writing opens while the full search is still pending', async ({ page }) => {
	// Idle loading may already have completed. Check the public wire format
	// separately from the browser assertion that no body response is needed.
	const titles = await page.request.get('/api/search/titles');
	let release = () => {};
	const stalled = new Promise((resolve) => {
		release = () => resolve(undefined);
	});
	await page.route('**/api/search?*', async (route) => {
		await stalled;
		await route.abort();
	});
	await page.keyboard.press('Control+k');
	const input = page.locator('#site-search');
	const first = page.locator('.search-result').first();
	try {
		const index = await titles.json();
		const article = index.find((/** @type {{url:string}} */ item) => item.url === '/shorter');
		expect(article.title).toContain('shorter');
		expect(Object.keys(article).sort()).toEqual([
			'date',
			'id',
			'source',
			'tags',
			'title',
			'type',
			'url',
			'year'
		]);
		await input.fill('shorter');
		await expect(first).toHaveAttribute('href', '/shorter');
		await page.getByRole('button', { name: 'Writing', exact: true }).click();
		await expect(input).toHaveValue('shorter type:article ');
		await expect(first).toHaveAttribute('href', '/shorter');
		await expect(first).toHaveAttribute('aria-selected', 'true');
		await expect(page.locator('.search-status')).toContainText('Title matches');
		await expect(page.locator('dialog .search-empty')).toHaveCount(0);
		await input.press('Enter');
		await expect(page).toHaveURL(/\/shorter$/);
	} finally {
		release();
	}
});

test('a delayed full search keeps keyboard selection and the article link', async ({ page }) => {
	const titles = [
		{
			id: 'article:/shorter',
			title: 'A game, only shorter',
			type: 'article',
			url: '/shorter',
			year: '2026',
			tags: []
		},
		{
			id: 'article:/notes',
			title: 'Shorter notes',
			type: 'article',
			url: '/notes',
			year: '2025',
			tags: []
		}
	];
	await page.route('**/api/search/titles', (route) => route.fulfill({ json: titles }));
	await page.reload();
	await expect(page.locator('#notebook-search input[type=hidden][name=q]')).toBeAttached();
	let release = () => {};
	const stalled = new Promise((resolve) => {
		release = () => resolve(undefined);
	});
	await page.route('**/api/search?*', async (route) => {
		await stalled;
		await route.fulfill({
			json: { total: 2, results: [titles[1], { ...titles[0], url: '/shorter#body' }] }
		});
	});
	await page.keyboard.press('Control+k');
	const input = page.locator('#site-search');
	await input.fill('shorter type:article ');
	const first = page.locator('.search-result').first();
	await expect(first).toHaveAttribute('href', '/shorter');
	await input.press('ArrowDown');
	const selected = page.locator('.search-result[aria-selected=true]');
	await expect(selected).toHaveAttribute('href', '/notes');
	release();
	await expect(page.locator('.search-status')).toContainText('2 catalog matches');
	await expect(first).toHaveAttribute('href', '/shorter');
	await expect(selected).toHaveAttribute('href', '/notes');
});

test('a title lookup failure leaves full-text search available', async ({ page }) => {
	// The initial page can finish its idle fetch before the failure is installed.
	await page.addInitScript(() => localStorage.removeItem('swyx:article-titles:v1'));
	await page.route('**/api/search/titles', (route) => route.abort());
	await page.reload();
	await expect(page.locator('#notebook-search input[type=hidden][name=q]')).toBeAttached();
	await page.route('**/api/search?*', (route) =>
		route.fulfill({
			json: {
				total: 1,
				results: [
					{
						id: 'article:/note',
						type: 'article',
						title: 'Essay',
						url: '/note#section',
						year: '',
						snippet: 'A shorter paragraph.'
					}
				]
			}
		})
	);
	await page.keyboard.press('Control+k');
	await page.locator('#site-search').fill('shorter');
	await expect(page.locator('.search-result').first()).toHaveAttribute('href', '/note#section');
});

test('title matches remain usable on full search failure and clear on an incompatible filter', async ({
	page
}) => {
	await page.route('**/api/search?*', (route) => route.fulfill({ status: 503 }));
	await page.keyboard.press('Control+k');
	const input = page.locator('#site-search');
	await input.fill('shorter type:article ');
	const first = page.locator('.search-result').first();
	await expect(first).toHaveAttribute('href', '/shorter');
	await expect(page.locator('.search-status')).toContainText('Full search unavailable');
	await expect(first).toHaveAttribute('aria-selected', 'true');
	await page.getByRole('button', { name: 'Talks', exact: true }).click();
	await expect(page.locator('.search-result[href="/shorter"]')).toHaveCount(0);
});

test('dialog reports only completed anonymous queries and reuses a recent list', async ({
	page
}) => {
	/** @type {{first:number,duration:number,name:string,cache:string,phases:Record<string,number>}[]} */
	const events = [];
	let searches = 0;
	await page.route('**/api/search/timing', async (route) => {
		events.push(route.request().postDataJSON());
		await route.fulfill({ status: 204 });
	});
	await page.route('**/api/search?*', async (route) => {
		searches++;
		await route.fulfill({
			headers: { 'Server-Timing': 'worker;dur=72, generation;dur=23' },
			json: {
				total: 1,
				results: [
					{
						id: 'article:/shorter',
						type: 'article',
						title: 'Shorter',
						url: '/shorter',
						year: '2026',
						snippet: 'In games'
					}
				],
				timing: { cache: 'hit', indexState: 'unused', loadMs: 23, searchMs: 0, indexMs: 0 },
				mode: 'hybrid'
			}
		});
	});
	await page.keyboard.press('Control+k');
	const input = page.locator('#site-search');
	await input.fill('shorter type:article ');
	await expect.poll(() => events.length).toBe(1);
	expect(events[0]).toMatchObject({
		name: 'shorter type:article',
		surface: 'dialog',
		cache: 'hit',
		count: 1,
		mode: 'hybrid',
		status: 'ok'
	});
	expect(events[0].first).toBeLessThanOrEqual(events[0].duration);
	expect(events[0].phases).toMatchObject({
		catalog_ms: 23,
		search_ms: 0,
		index_ms: 0,
		index_state: 'unused'
	});
	expect(events[0].phases.open_ms).toBeGreaterThanOrEqual(0);
	expect(events[0].phases.request_wait_ms).toBeGreaterThanOrEqual(0);
	expect(events[0].phases.worker_ms).toBe(72);
	expect(events[0].phases.generation_ms).toBe(23);
	const { dispatch_ms, ttfb_ms, download_ms, render_ms } = events[0].phases;
	expect(dispatch_ms).toBeGreaterThanOrEqual(75);
	for (const span of [ttfb_ms, download_ms, render_ms]) expect(span).toBeGreaterThanOrEqual(0);
	expect(dispatch_ms + ttfb_ms + download_ms + render_ms).toBeCloseTo(events[0].duration, 1);
	expect(JSON.stringify(events[0]).length).toBeLessThan(1024);
	await input.fill('my_private_text@example.com');
	await expect.poll(() => events.length).toBe(2);
	expect(events[1].name).toBe('other');
	expect(JSON.stringify(events)).not.toContain('my_private_text');
	await input.fill('shorter type:article ');
	await expect.poll(() => events.length).toBe(3);
	expect(events[2].cache).toBe('memory');
	expect(searches).toBe(2);
});

test('opening all results excludes time spent reading the previous page', async ({ page }) => {
	await page.goto('/');
	/** @type {{name: string, duration: number}[]} */
	const metrics = [];
	await page.route('**/api/search/timing', async (route) => {
		const event = route.request().postDataJSON();
		if (event.surface === 'results' && !event.kind) metrics.push(event);
		await route.fulfill({ status: 204 });
	});
	await page.locator('.search-trigger').click();
	await page.locator('#site-search').fill('shorter type:article ');
	await expect(page.locator('.all-results')).toBeVisible();
	// Compare the reported duration with the actual navigation window. A slow test
	// runner must not break the assertion, and time spent on the home page must not count.
	await page.waitForFunction(() => performance.now() > 500);
	const start = await page.evaluate(() => performance.now());
	await page.locator('.all-results').click();
	await expect(page.locator('#full-search')).toHaveValue('shorter type:article');
	await expect.poll(() => metrics.length).toBe(1);
	const end = await page.evaluate(() => performance.now());
	expect(metrics[0].name).toBe('shorter type:article');
	expect(metrics[0].duration).toBeGreaterThan(0);
	expect(metrics[0].duration).toBeLessThanOrEqual(end - start + 1);
});

test('idle loading allows a version lookup offline on first open and reopen', async ({
	context
}) => {
	// Separate page so a request from the shared initial navigation can't race the fixture.
	const page = await context.newPage();
	const entries = ['6.2', '6.3', '6.30'].map((v, i) => ({
		title: 'GPT-' + v + ' Astra',
		id: 'article:/release-' + i,
		url: '/release-' + i,
		year: '2026',
		date: '2026-06-15',
		type: 'article',
		source: 'swyx.io',
		tags: []
	}));
	await page.route('**/api/search?*', (route) => route.abort());
	let requests = 0;
	await page.route('**/api/search/titles', (route) => {
		requests++;
		return route.fulfill({ json: entries });
	});
	// Warming must finish before the reader signals search intent.
	const warmed = page.waitForResponse('**/api/search/titles').then((r) => r.finished());
	await page.goto('/search');
	await warmed;
	await expect(page.locator('#notebook-search input[type=hidden][name=q]')).toBeAttached();
	const input = page.locator('#site-search');
	await page.keyboard.press('Control+k');
	await input.fill('6.3 astra');
	await expect(page.getByRole('option', { name: /GPT-6.3/ })).toHaveAttribute('href', '/release-1');
	await expect(page.locator('.search-result')).toHaveCount(1);
	await input.press('Escape');
	await expect(input).toHaveCount(0);
	await page.route('**/api/search/titles', (route) => route.abort());
	await page.keyboard.press('Control+k');
	await input.fill('6.3 astra type:article ');
	await expect(page.locator('.search-result').first()).toHaveAttribute('href', '/release-1');
	await input.press('ArrowDown');
	await expect(page.locator('.search-result').first()).toHaveAttribute('aria-selected', 'true');
	expect(requests).toBe(1);
});
test('date order is shareable, preserves the current query and filters and resets pagination', async ({
	page
}) => {
	/** @type {unknown[]} */
	const searches = [];
	/** @type {string[]} */
	const errors = [];
	page.on('pageerror', (error) => errors.push(error.message));
	await page.route('**/api/search/timing', async (route) => {
		const event = route.request().postDataJSON();
		if (event.kind === 'lookup') searches.push(event);
		await route.fulfill({ status: 204 });
	});
	await page.goto('/search?q=react&type=article&page=2');
	await expect(page.locator('#notebook-search input[type=hidden][name=q]')).toBeAttached();
	const sort = page.getByRole('combobox', { name: 'Sort by' });
	const draft = page.locator('#full-search');
	await draft.fill('"unsubmitted');
	await sort.selectOption('newest');
	await expect(page).toHaveURL(/sort=newest/);
	await expect(page.locator('#notebook-search input[type=hidden][name=q]')).toBeAttached();
	await expect(draft).toHaveValue('"unsubmitted');
	const params = new URL(page.url()).searchParams;
	expect(params.get('q')).toBe('react');
	expect(params.get('type')).toBe('article');
	expect(params.has('page')).toBe(false);
	const years = await page.locator('.complete-results .meta').allTextContents();
	const dated = years.map((s) => Number(s.match(/\d{4}/)?.[0])).filter(Boolean);
	expect(dated.length).toBeGreaterThan(1);
	expect(dated).toEqual([...dated].sort((a, b) => b - a));
	const next = page.getByRole('link', { name: /Next →/ });
	if (await next.count()) await expect(next).toHaveAttribute('href', /sort=newest/);
	await sort.selectOption('oldest');
	await expect(page).toHaveURL(/sort=oldest/);
	await expect(page.locator('#notebook-search input[type=hidden][name=q]')).toBeAttached();
	await page.goBack();
	await expect(sort).toHaveValue('newest');
	expect(searches).toHaveLength(0);
	expect(errors).toEqual([]);
});

test('the dialog sends one public group on activation without the raw query', async ({ page }) => {
	/** @type {unknown[]} */
	const lookups = [];
	await page.route('**/api/search/timing', async (route) => {
		const payload = route.request().postDataJSON();
		if (payload.kind === 'lookup') lookups.push(payload);
		await route.fulfill({ status: 204 });
	});
	await page.route('**/api/search?*', (route) => route.abort());
	await page.keyboard.press('Control+k');
	const input = page.locator('#site-search');
	await input.fill('private-person@example.com');
	await input.fill('Software 3.0 and the AI Engineer Landscape (talk notes & slides)');
	const result = page.locator('.search-result').first();
	await expect(result).toHaveAttribute('href', '/ai-landscape');
	expect(lookups).toEqual([]);
	await input.press('Enter');
	await expect
		.poll(() => lookups)
		.toEqual([{ kind: 'lookup', surface: 'dialog', name: 'writing:ai-landscape' }]);
});

test('return visits find public slugs and redirect aliases with both searches offline', async ({
	page
}) => {
	await expect
		.poll(() => page.evaluate(() => localStorage.getItem('swyx:article-titles:v1')))
		.toContain('learn-in-public');
	await page.route('**/api/search**', (route) => route.abort());
	await page.reload();
	await expect(page.locator('#notebook-search input[type=hidden][name=q]')).toBeAttached();
	await page.keyboard.press('Control+k');
	const input = page.locator('#site-search');
	for (const [q, path] of [
		['shorter type:article ', '/shorter'],
		['lip', '/learn-in-public'],
		['create-luck', '/luck']
	]) {
		await input.fill(q);
		await expect(page.locator('.search-result').first()).toHaveAttribute('href', path);
	}
	await input.fill('lip type:talk ');
	await expect(page.locator('.search-result[href="/learn-in-public"]')).toHaveCount(0);
});

test('a redirect alias opens the same article in quick and complete results', async ({ page }) => {
	await page.keyboard.press('Control+k');
	await page.locator('#site-search').fill('lip');
	await expect(page.locator('.search-result').first()).toHaveAttribute('href', '/learn-in-public');
	await expect(page.locator('.search-status')).toContainText('catalog match');
	await expect(page.locator('.search-result').first()).toHaveAttribute('href', '/learn-in-public');
	const api = await page.request.get('/api/search?q=lip&limit=8');
	expect((await api.json()).results[0].url).toBe('/learn-in-public');
});
