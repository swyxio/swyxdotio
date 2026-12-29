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
