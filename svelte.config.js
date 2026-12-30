import adapter from '@sveltejs/adapter-cloudflare';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

/** @type {import('@sveltejs/kit').Config} */
const config = {
	preprocess: [vitePreprocess()],

	kit: {
		adapter: adapter({
			// The adapter deletes and regenerates its configured main file.
			// Keep the deployment wrapper separate from that build output.
			config: 'wrangler.sveltekit.toml',
			// Vite site previews must not require a remote AI session to render pages.
			// Authenticated remote bindings remain available through Wrangler preview.
			platformProxy: { remoteBindings: false }
		})
		// https://kit.svelte.dev/docs/configuration#csp
		// csp: {
		// 	directives: {
		// 		'script-src': ['self']
		// 	},
		// 	reportOnly: {
		// 		'script-src': ['self']
		// 	}
		// }
	}
};

export default config;
