import { markPassage } from '../src/lib/notebook-passage.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { articleFeatures } from '../src/lib/article-toc.js';

test('detects headings in rendered articles, including malformed authored HTML', () => {
	for (const html of [
		'<h2>Section</h2>',
		'<div><H3 class="part">Section</H3></div>',
		'</p><h1>Section</h1>'
	]) {
		assert.equal(articleFeatures(html).hasSections, true, html);
	}
});

test('ignores headings that cannot appear in the article contents', () => {
	for (const html of [
		'<p>No sections.</p>',
		'<pre><code>&lt;h2&gt;Example&lt;/h2&gt;</code></pre>',
		'<script>const example = "<h2>Example</h2>"</script>',
		'<template><h2>Template</h2></template>',
		'<noscript><h2>No scripts</h2></noscript>',
		'<h2 id="table-of-contents">Contents</h2><h3 data-toc-ignore>Ignored</h3>',
		'<h4>Too deep</h4>'
	]) {
		assert.equal(articleFeatures(html).hasSections, false, html);
	}
});

test('the notebook follows a unique quote through edits and leaves the source HTML intact', () => {
	const quote = "I didn't want to quit my job.";
	const source = '<p><strong>I didn&#39;t want to quit my job.</strong> After.</p>';
	for (const prefix of ['', '<h2>New preface</h2><p>Extra context.</p>']) {
		const html = prefix + source;
		const { passage } = articleFeatures(html, quote);
		assert.ok(passage);
		const marked = markPassage(html, passage, 'A <new> thought & a question.');
		assert.equal(
			marked,
			prefix +
				'<p><strong><mark id="notebook-note" tabindex="-1">I didn&#39;t want to quit my job.</mark></strong> After.<span role="note" class="notebook-aside">A &lt;new&gt; thought &amp; a question.</span></p>'
		);
	}
});

test('unmatched, ambiguous or non-prose quotes never mark unrelated text', () => {
	for (const html of [
		'<p>Gone</p>',
		'<p>Here Here</p>',
		'<p>Here</p><li>Here</li>',
		'<p title="Here">Elsewhere</p>',
		'<script>Here</script>',
		'<p><code>Here</code></p>',
		'<p><a href="/target">Here</a></p>',
		'<p id="notebook-note">Here</p>'
	])
		assert.equal(articleFeatures(html, 'Here').passage, undefined, html);
	assert.ok(articleFeatures('<ul><li><strong><em>Here</em></strong></li></ul>', 'Here').passage);
});
