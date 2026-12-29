import assert from 'node:assert/strict';
import test from 'node:test';
import { missingPublication } from '../src/lib/content-publication.js';
import { APPROVED_POSTERS_GH_USERNAME, GH_PUBLISHED_TAGS } from '../src/lib/siteConfig.js';

const publication = {
	action: 'labeled',
	label: { name: GH_PUBLISHED_TAGS[0] },
	issue: {
		html_url: 'https://github.com/example/site/issues/660',
		user: { login: APPROVED_POSTERS_GH_USERNAME[0] }
	}
};

test('retry when the signed label arrives before GitHub lists the article', () => {
	assert.equal(missingPublication(publication, []), true);
	assert.equal(
		missingPublication(publication, [{ ghMetadata: { issueUrl: publication.issue.html_url } }]),
		false
	);
});
test('other issue activity cannot schedule extra refreshes', () => {
	for (const event of [
		{ ...publication, action: 'unlabeled' },
		{ ...publication, action: 'edited' },
		{ ...publication, label: { name: 'bug' } },
		{ ...publication, issue: { ...publication.issue, user: { login: 'someone-else' } } },
		{ ...publication, issue: { user: publication.issue.user } }
	])
		assert.equal(missingPublication(event, []), false);
});
