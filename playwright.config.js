/** @type {import('@playwright/test').PlaywrightTestConfig} */
const config = {
	webServer: {
		command:
			'npm run build && npm run preview:seed && npm exec -- wrangler d1 migrations apply TABS_DB --local --persist-to .wrangler/preview && npm run preview:draw -- --local --persist-to .wrangler/preview --port 4173 --env-file tests/fixtures/draw.dev.vars',
		port: 4173,
		timeout: 120_000,
		reuseExistingServer: !process.env.CI
	},
	use: {
		baseURL: 'http://127.0.0.1:4173',
		launchOptions: {
			executablePath: process.env.CHROMIUM_PATH || undefined,
			args:
				process.env.PLAYWRIGHT_EXPERIMENTAL === '1'
					? ['--enable-experimental-web-platform-features']
					: []
		}
	},
	testDir: 'tests',
	// Node's .test.mjs suites run with `node --test`, not inside Playwright's loader.
	testMatch: '**/*.spec.js'
};

export default config;
