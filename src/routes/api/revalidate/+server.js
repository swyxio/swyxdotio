// On-demand revalidation: GitHub Issues webhook -> refresh the KV manifest and
// roll the cache generation, so every edge naturally stops reading older
// cached renders as the KV update propagates.
//
// Configure a GitHub webhook (content-type application/json, event: Issues)
// pointing at https://<site>/api/revalidate with secret = GH_WEBHOOK_SECRET.
import { error, json } from '@sveltejs/kit';
import slugify from 'slugify';
import {
	DuplicateSlugError,
	missingPublication,
	readIssueMatter
} from '$lib/content-publication.js';
import { refreshContentManifest } from '$lib/content';
import { readContentCacheGeneration } from '$lib/content-manifest';
import { assertBlogSlug } from '$lib/slug';
import { env } from '$env/dynamic/private';

export const prerender = false;

/**
 * @typedef {{ body?: string, title: string, html_url?: string, user?: {login:string} }} GithubWebhookIssue
 * @typedef {{ action: string, label?: {name:string}, issue: GithubWebhookIssue, changes?: { body?: { from?: string }, title?: { from?: string } } }} GithubIssuesWebhook
 */

/**
 * Constant-time-ish HMAC SHA-256 verification of the GitHub signature.
 * @param {string} secret
 * @param {string} payload
 * @param {string | null} signatureHeader
 */
async function verifySignature(secret, payload, signatureHeader) {
	if (!signatureHeader?.startsWith('sha256=')) return false;
	const enc = new TextEncoder();
	const key = await crypto.subtle.importKey(
		'raw',
		enc.encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	const sigBuffer = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
	const expected =
		'sha256=' + [...new Uint8Array(sigBuffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
	// length-safe compare
	if (expected.length !== signatureHeader.length) return false;
	let mismatch = 0;
	for (let i = 0; i < expected.length; i++) {
		mismatch |= expected.charCodeAt(i) ^ signatureHeader.charCodeAt(i);
	}
	return mismatch === 0;
}

/**
 * Derive the post slug from the issue, mirroring parseIssue() in content.js.
 * @param {GithubWebhookIssue} issue
 */
function deriveSlug(issue) {
	try {
		const { data } = readIssueMatter(issue.body || '', issue.html_url || 'webhook');
		let slug;
		if (data.slug) slug = data.slug;
		else if (data.devToUrl) slug = data.devToUrl.split('/')[4];
		else slug = slugify(data.title ?? issue.title, { remove: /[*+~.()'"!:@]/g });
		return assertBlogSlug(slug);
	} catch {
		return null;
	}
}

/**
 * Derive the previous slug when an edit renamed the post URL.
 * @param {GithubIssuesWebhook} payload
 */
function derivePreviousSlug(payload) {
	const previousBody = payload.changes?.body?.from;
	const previousTitle = payload.changes?.title?.from;
	if (!previousBody && !previousTitle) return null;
	return deriveSlug({
		...payload.issue,
		body: previousBody ?? payload.issue.body,
		title: previousTitle ?? payload.issue.title
	});
}

/** @type {import('./$types').RequestHandler} */
export async function POST({ request, platform, fetch }) {
	const secret = env.GH_WEBHOOK_SECRET;
	if (!secret) throw error(500, 'GH_WEBHOOK_SECRET not configured');

	const raw = await request.text();
	const signature = request.headers.get('x-hub-signature-256');
	if (!(await verifySignature(secret, raw, signature))) {
		throw error(401, 'invalid signature');
	}

	const event = request.headers.get('x-github-event');
	if (event !== 'issues') {
		return json({ ok: true, skipped: `event ${event}` });
	}

	/** @type {GithubIssuesWebhook} */
	const payload = JSON.parse(raw);
	const slug = deriveSlug(payload.issue);
	const previousSlug = derivePreviousSlug(payload);
	const refresh = () =>
		refreshContentManifest(fetch, platform?.env?.CONTENT_MANIFEST, {
			requireManifestWrite: true,
			context: platform?.context
		});
	let refreshedBlogposts;
	try {
		refreshedBlogposts = await refresh();
	} catch (err) {
		if (err instanceof DuplicateSlugError) {
			console.error(err.message);
			throw error(422, err.message);
		}
		console.error('Content manifest refresh failed; keeping existing edge cache', {
			errorName: err instanceof Error ? err.name : 'unknown'
		});
		throw error(502, 'content manifest refresh failed');
	}

	// GitHub can acknowledge publication before its Issues list includes the new
	// label (#660). Retry once outside the webhook response using the trusted list.
	const retry = platform?.context && slug && missingPublication(payload, refreshedBlogposts);
	if (retry) {
		platform.context.waitUntil(
			new Promise((resolve) => setTimeout(resolve, 10_000))
				.then(refresh)
				.then((posts) => {
					if (missingPublication(payload, posts))
						console.warn('Publication still absent after refresh', { slug });
				})
				.catch((err) =>
					console.error('Publication refresh retry failed', { slug, errorName: err?.name })
				)
		);
	}

	// URLs whose cached render is affected by a publish/edit.
	const paths = [
		'/',
		'/ideas',
		'/rss.xml',
		'/sitemap.xml',
		'/llms',
		'/llms.txt',
		'/llms.md',
		'/api/listContent.json',
		'/api/latestPosts.json',
		'/api/search/titles'
	];
	if (slug) {
		paths.push(`/${slug}`, `/${slug}.md`, `/api/ideas/${slug}.json`);
	}
	if (previousSlug && previousSlug !== slug) {
		paths.push(`/${previousSlug}`, `/${previousSlug}.md`, `/api/ideas/${previousSlug}.json`);
	}
	const cacheGeneration = await readContentCacheGeneration(platform?.env?.CONTENT_MANIFEST);

	return json({
		ok: true,
		action: payload.action,
		publicationRetryScheduled: Boolean(retry),
		slug,
		previousSlug,
		invalidatedPaths: paths,
		cacheGeneration,
		refreshedBlogposts: refreshedBlogposts.length
	});
}
