/**
 * Build an actionable error for an issue whose frontmatter or body failed to parse.
 * @param {{ title?: string, html_url?: string }} issue
 * @param {unknown} error
 */
export function contentIssueError(issue, error) {
	const title = issue?.title || 'untitled issue';
	const url = issue?.html_url || 'unknown issue URL';
	const reason = error instanceof Error ? error.message : String(error);
	return new Error(`Could not parse content for issue "${title}" (${url}): ${reason}`, {
		cause: error
	});
}
