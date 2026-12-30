import assert from 'node:assert/strict';
import test from 'node:test';
import { contentIssueError } from '../src/lib/content-issue-error.js';

test('content issue errors include the issue title, URL and underlying reason', () => {
	const issue = { title: 'Duplicate slug post', html_url: 'https://github.com/swyxio/swyxdotio/issues/123' };
	const error = contentIssueError(issue, new Error('duplicated mapping key'));

	assert.match(error.message, /Duplicate slug post/);
	assert.match(error.message, /issues\/123/);
	assert.match(error.message, /duplicated mapping key/);
	assert.equal(error.cause.message, 'duplicated mapping key');
});

test('content issue errors tolerate missing issue metadata', () => {
	const error = contentIssueError({}, new Error('bad frontmatter'));
	assert.match(error.message, /untitled issue/);
	assert.match(error.message, /unknown issue URL/);
	assert.match(error.message, /bad frontmatter/);
});
