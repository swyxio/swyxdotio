// Run with fresh browser contexts while the production Worker changes versions.
// Do not join a room, execute third-party scripts or send reader analytics.
import { chromium } from '@playwright/test';
const base = new URL(process.env.READER_BASE || 'https://swyx.io');
const samples = Number(process.env.READER_SAMPLES || 3);
if (!Number.isInteger(samples) || samples < 1 || samples > 60) throw new Error('Use 1–60 samples');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
try {
	for (let i = 0; i < samples; i++) {
		const page = await browser.newPage({ serviceWorkers: 'block' });
		const observations = [];
		const entries = /^\/_app\/immutable\/entry\/(?:app|start)\.[\w-]+\.js$/;
		let errors = 0;
		const failedImports = [];
		page.on('requestfailed', (req) => {
			const url = new URL(req.url());
			if (url.origin === base.origin && entries.test(url.pathname))
				failedImports.push({ path: url.pathname, reason: req.failure()?.errorText?.slice(0, 100) });
		});
		page.on('pageerror', () => errors++);
		page.on('response', (res) => {
			const url = new URL(res.url());
			if (
				url.origin !== base.origin ||
				!(res.request().resourceType() === 'document' || entries.test(url.pathname))
			)
				return;
			const h = res.headers();
			observations.push({
				path: url.pathname,
				status: res.status(),
				type: h['content-type'],
				cache: h['cache-control'],
				edge: h['cf-cache-status'],
				age: h.age,
				revision: h['x-swyx-commit'] || h['x-swyx-revision'] || h['x-swyx-version']
			});
		});
		await page.route('**/*', (route) => {
			const u = new URL(route.request().url());
			return u.origin === base.origin &&
				route.request().method() === 'GET' &&
				!u.pathname.startsWith('/api/')
				? route.continue()
				: route.abort();
		});
		let hydrated = false;
		try {
			await page.goto(new URL('/america250', base).href, { waitUntil: 'commit', timeout: 15000 });
			// LiveChat renders this button only after onMount sets ready. A visible
			// article or a successful document response alone cannot pass the probe.
			const settings = page.getByRole('button', { name: 'Live reader settings' });
			await settings.click({ timeout: 12000 });
			await page.waitForFunction(
				() =>
					document
						.querySelector('button[aria-label="Live reader settings"]')
						?.getAttribute('aria-expanded') === 'true',
				null,
				{ timeout: 5000 }
			);
			hydrated = true;
		} catch {
			errors++;
		}
		const modules = observations.filter((o) => entries.test(o.path));
		const healthy =
			hydrated &&
			!errors &&
			modules.length === 2 &&
			modules.every((e) => e.status === 200 && /javascript/.test(e.type));
		console.log(
			JSON.stringify({
				at: new Date().toISOString(),
				sample: i + 1,
				observations,
				failedImports,
				errors,
				hydrated,
				healthy
			})
		);
		if (!healthy) process.exitCode = 1;
		await page.close();
		if (i + 1 < samples) await new Promise((resolve) => setTimeout(resolve, 2000));
	}
} finally {
	await browser.close();
}
