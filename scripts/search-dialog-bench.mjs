import { chromium } from '@playwright/test';
import { caseName, searchCases } from '../src/lib/search-cases.js';
import { captureSearchBatch, searchEvent, searchPhases } from '../src/lib/search-metrics.js';
import {
	addResidual,
	releaseOptions,
	releaseSummary,
	engineCoverage,
	percentiles,
	probeOrder,
	probeTimings
} from './search-monitor.mjs';

// Replay the same six lookups per fresh dialog, measuring selectable and enriched
// results separately. No cookies, third-party analytics or persistent browser profile.
const base = new URL(process.env.SEARCH_BASE || 'https://swyx.io').origin;
const report = process.argv.includes('--posthog');
if (report && base !== 'https://swyx.io') throw new Error('Only report production probes');
const rounds = Number(process.env.SEARCH_ROUNDS || 5);
if (!Number.isInteger(rounds) || rounds < 1 || rounds > 10) throw new Error('Use 1–10 rounds');
const { release, baseline } = releaseOptions(process.argv);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const order = probeOrder(
	[0, 1, 4, 2, 8, 7].map((i) => searchCases[i]),
	release ? 0 : undefined
);
const rows = [];
const batch = [];
try {
	for (let round = 0; round < rounds; round++) {
		const page = await browser.newPage({ viewport: { width: 686, height: 630 } });
		let readerPhases;
		let expected;
		await page.route('**/*', (route) => {
			// Capture our own bounded client spans locally. Never send a probe as a reader.
			if (route.request().url() === base + '/api/search/timing') {
				const v = route.request().postDataJSON();
				if (v?.surface === 'dialog' && !v.kind && v.name === expected)
					readerPhases = searchPhases(v.phases);
				return route.abort();
			}
			const url = new URL(route.request().url());
			return url.origin === base && url.pathname !== '/api/search/timing'
				? route.continue()
				: route.abort();
		});
		await page.addInitScript(() => {
			window.addEventListener(
				'keydown',
				(event) => {
					if (event.key.toLowerCase() === 'k' && (event.ctrlKey || event.metaKey))
						queueMicrotask(() => {
							document.documentElement.dataset.probeShortcut = event.defaultPrevented
								? 'handled'
								: 'ignored';
						});
				},
				true
			);
		});
		await page.goto(base + '/', { waitUntil: 'load', timeout: 60000 });
		await page.waitForTimeout(500);
		for (const [offset, query] of order.entries()) {
			const input = page.locator('#site-search');
			const name = caseName(query);
			const opened = performance.now();
			let start = opened;
			const row = { name, round, position: offset + 1, status: 'error' };
			// Bind server phases to this dialog's own response, including cache hits.
			// Keep the URL and headers in-process and emit only bounded phase values.
			let api;
			expected = name;
			readerPhases = undefined;
			const response = (res) => {
				const url = new URL(res.url());
				if (
					url.origin === base &&
					url.pathname === '/api/search' &&
					url.searchParams.get('q') === query.q
				)
					api = res;
			};
			page.on('response', response);
			try {
				row.ready_at_press = await page.evaluate(() => {
					delete document.documentElement.dataset.probeShortcut;
					return 'searchReady' in document.documentElement.dataset;
				});
				await page.keyboard.press('Control+k');
				await input.waitFor({ timeout: 10000 });
				row.input_seen = true;
				row.open_ms = Math.round(performance.now() - opened);
				start = performance.now();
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
			page.off('response', response);
			Object.assign(
				row,
				await page
					.evaluate(() => ({
						shortcut: document.documentElement.dataset.probeShortcut || 'missing',
						mounted: 'searchReady' in document.documentElement.dataset,
						dialog_open: !!document.querySelector('dialog[open].search-dialog'),
						input_visible: !!document.querySelector('#site-search')?.getClientRects().length
					}))
					.catch(() => ({ probe_interrupted: true }))
			);
			Object.assign(row, readerPhases);
			if (api) {
				const headers = new Headers(api.headers());
				Object.assign(row, probeTimings(headers));
				const cache = headers.get('x-search-cache');
				if (['hit', 'miss', 'bypass'].includes(cache)) row.cache = cache;
				row.http = api.status();
				// Playwright timings are relative to request start. responseEnd is
				// unavailable for interrupted transfers and must never count as zero.
				const t = api.request().timing();
				if (row.ttfb_ms === undefined && t.responseStart >= 0) {
					row.ttfb_ms = Math.round(t.responseStart);
					if (t.responseEnd >= t.responseStart) {
						row.download_ms = Math.round(t.responseEnd - t.responseStart);
					}
				}

				if (t.connectStart >= 0 && t.connectEnd >= t.connectStart)
					row.connect_ms = Math.round(t.connectEnd - t.connectStart);
				if (t.domainLookupStart >= 0 && t.domainLookupEnd >= t.domainLookupStart)
					row.dns_ms = Math.round(t.domainLookupEnd - t.domainLookupStart);
				addResidual(row);
			}
			const didOpen = row.open_ms !== undefined;
			// Before input is visible, start is still the keyboard shortcut. On timeout
			// report the observed wait as a lower bound even though no edit was possible.

			if (!didOpen) {
				row.open_ms ??= row.done;
				row.open_failed = true;
				delete row.done;
			}
			rows.push(row);
			if (!didOpen) break;
			const event = searchEvent(query, {
				surface: 'probe',
				status: row.status,
				count: row.total ?? 0,
				duration: row.done,
				first: row.first,
				cache: row.cache,
				phases: row
			});
			event.properties.round = round;
			event.properties.probe_position = row.position;
			event.properties.sample_kind = 'chromium';
			event.timestamp = new Date().toISOString();
			batch.push(event);
			if (row.status === 'error') break;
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
const done = percentiles(
	rows.filter((row) => row.input_seen && Number.isFinite(row.done)).map((row) => row.done)
);
const coverage = engineCoverage(rows.filter((row) => Number.isFinite(row.done)));
for (const event of batch) event.properties.cold_coverage = coverage.cold_coverage;
const stalls = rows.filter(
	(row) => row.first > 1000 || row.open_ms > 1000 || row.open_failed || row.done > 1500
);
console.log(
	JSON.stringify(
		{
			...(release ? releaseSummary(rows, baseline) : {}),
			first,
			done,
			failures,
			stalls,
			coverage,
			rows
		},
		null,
		2
	)
);
if (report) await captureSearchBatch(batch);
if (failures.length || stalls.length || first.p95 > 1000 || done.p95 > 1500) process.exitCode = 1;
