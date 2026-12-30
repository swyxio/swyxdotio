import matter from 'gray-matter';
import { APPROVED_POSTERS_GH_USERNAME, GH_PUBLISHED_TAGS } from './siteConfig.js';

/**
 * A label event can precede the issue in GitHub's filtered list. Only retry a
 * missing, approved publication. A replay must never insert the webhook body.
 * @param {{action:string,label?:{name:string},issue:{html_url?:string,user?:{login:string}}}} event
 * @param {Pick<import('./types').ContentItem, 'ghMetadata'>[]} posts
 */
export function missingPublication(event, posts) {
	const { action, label, issue } = event;
	return (
		action === 'labeled' &&
		GH_PUBLISHED_TAGS.includes(label?.name ?? '') &&
		APPROVED_POSTERS_GH_USERNAME.includes(issue.user?.login ?? '') &&
		!!issue.html_url &&
		!posts.some((post) => post.ghMetadata?.issueUrl === issue.html_url)
	);
}

/** A safe diagnostic for a signed webhook. YAML exceptions can include the full draft. */
export class DuplicateSlugError extends Error {
	/** @param {string} url @param {number} line */
	constructor(url, line) {
		super(
			`Duplicate slug in ${url} at line ${line}. Keep one slug key, e.g. slug: new-name (no leading slash). The previous publication is still active.`
		);
		this.name = 'DuplicateSlugError';
	}
}

/** @param {string} source @param {string} issueUrl */
export function readIssueMatter(source, issueUrl) {
	try {
		// gray-matter caches before parsing. An options object bypasses any
		// empty result left behind by a failed webhook or a previous refresh.
		return matter(source, {});
	} catch (error) {
		const yaml = /** @type {{reason?:string,mark?:{line:number}}} */ (error);
		const line = yaml.mark?.line;
		// gray-matter removes the opening fence, retaining the following newline.
		if (
			yaml.reason === 'duplicated mapping key' &&
			line !== undefined &&
			/^(?:slug|"slug"|'slug')\s*:/.test(source.split(/\r?\n/)[line] ?? '')
		) {
			throw new DuplicateSlugError(issueUrl, line + 1);
		}
		throw error;
	}
}
