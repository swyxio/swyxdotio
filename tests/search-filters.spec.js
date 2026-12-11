import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
	await page.goto('/search');
	await expect(page.locator('form[role=search] input[type=hidden][name=q]')).toBeAttached();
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
