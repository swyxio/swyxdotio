import assert from 'node:assert/strict';
import test from 'node:test';
import matter from 'gray-matter';
import {
	missingPublication,
	readIssueMatter,
	DuplicateSlugError
} from '../src/lib/content-publication.js';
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

test('duplicate slugs identify the issue and line without exposing unpublished YAML', () => {
	const url = publication.issue.html_url;
	const draft = '---\nslug: old-name\nslug: /new-name\ntoken: private\n---\nSecret';
	assert.throws(
		() => readIssueMatter(draft, url),
		(err) => {
			assert.ok(err instanceof DuplicateSlugError);
			assert.ok(err.message.includes(url));
			assert.match(err.message, /line 3.*slug: new-name/);
			assert.doesNotMatch(err.message, /private|Secret|old-name/);
			return true;
		}
	);
	assert.equal(readIssueMatter('---\nslug: new-name\n---\nBody', url).data.slug, 'new-name');
	assert.throws(
		() => readIssueMatter(draft.replaceAll('slug:', 'title:'), url),
		(err) => !(err instanceof DuplicateSlugError)
	);
});

test('webhook slug derivation and repeated manifest refreshes reject the same invalid body', () => {
	const body = '---\nslug: previous-post\nslug: /next-post\n---\nPrivate draft';
	const url = publication.issue.html_url;
	// Simulate a Worker that already inspected the invalid frontmatter with
	// the default parser. A failed parse can leave an empty cached object.
	assert.throws(() => matter(body));
	for (let attempt = 0; attempt < 2; attempt++) {
		assert.throws(() => readIssueMatter(body, url), DuplicateSlugError);
	}
	assert.equal(readIssueMatter('---\nslug: next-post\n---\nPublished', url).data.slug, 'next-post');
});
