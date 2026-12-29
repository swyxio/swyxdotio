import { chromium } from '@playwright/test';
import { caseName, searchCases } from '../src/lib/search-cases.js';
import { captureSearchBatch, searchEvent } from '../src/lib/search-metrics.js';
import { percentiles, probeOrder } from './search-monitor.mjs';

// Replay the same six lookups per fresh dialog, measuring selectable and enriched
// results separately. No cookies, third-party analytics or persistent browser profile.
const base = new URL(process.env.SEARCH_BASE || 'https://swyx.io').origin;
const report = process.argv.includes('--posthog');
if (report && base !== 'https://swyx.io') throw new Error('Only report production probes');
const rounds = Number(process.env.SEARCH_ROUNDS || 5);
if (!Number.isInteger(rounds) || rounds < 1 || rounds > 10) throw new Error('Use 1–10 rounds');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const order = probeOrder([0, 1, 4, 2, 8, 7].map((i) => searchCases[i]));
const rows = [];
const batch = [];
try {
	for (let round = 0; round < rounds; round++) {
		const page = await browser.newPage({ viewport: { width: 686, height: 630 } });
		await page.route('**/*', (route) => {
			const url = new URL(route.request().url());
			return url.origin === base && url.pathname !== '/api/search/timing'
				? route.continue()
				: route.abort();
		});
		await page.goto(base + '/', { waitUntil: 'load', timeout: 60000 });
		await page.waitForTimeout(500);
		for (const [offset, query] of order.entries()) {
			await page.keyboard.press('Control+k');
			const input = page.locator('#site-search');
			await input.waitFor({ timeout: 10000 });
			const name = caseName(query);
			const start = performance.now();
			const row = { name, round, position: offset + 1, status: 'error' };
			try {
				await input.fill(name + (query.type ? ' ' : ''));
				const first = page.locator('#site-search-options a').first();
				await first.waitFor({ state: 'visible', timeout: 12000 });
				row.first = Math.round(performance.now() - start);
				row.top = await first.getAttribute('href');
				const status = page.locator('.search-status');
				await page.waitForFunction(
					() =>
						/\d+ catalog match/.test(document.querySelector('.search-status')?.textContent || ''),
					null,
					{ timeout: 12000, polling: 'raf' }
				);
				row.done = Math.round(performance.now() - start);
				row.total = parseInt(await status.innerText(), 10);
				row.status =
					!query.target || row.top?.split('#')[0] === query.target ? 'ok' : 'wrong_result';
			} catch (err) {
				row.done = Math.round(performance.now() - start);
				row.error = err.name;
			}
			rows.push(row);
			const event = searchEvent(query, {
				surface: 'probe',
				status: row.status,
				count: row.total ?? 0,
				duration: row.done,
				first: row.first
			});
			event.properties.round = round;
			event.properties.probe_position = row.position;
			event.properties.sample_kind = 'chromium';
			event.timestamp = new Date().toISOString();
			batch.push(event);
			await input.press('Escape');
			await page.locator('dialog.search-dialog').waitFor({ state: 'detached' });
		}
		await page.close();
	}
} finally {
	await browser.close();
}
const failures = rows.filter((row) => row.status !== 'ok');
const first = percentiles(rows.map((row) => row.first).filter(Number.isFinite));
const done = percentiles(rows.map((row) => row.done));
console.log(JSON.stringify({ first, done, failures, rows }, null, 2));
if (report) await captureSearchBatch(batch);
if (failures.length || first.p95 > 1000 || done.p95 > 1500) process.exitCode = 1;
