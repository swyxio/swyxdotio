<script lang="ts">
	import { citeAnswer, type AnswerPart, type AnswerSource } from '$lib/search-citations';
	import { onDestroy } from 'svelte';
	import type { ParsedQuery } from '$lib/search-filters';
	export let query: ParsedQuery;
	$: writing =
		['all', 'article'].includes(query.filters.type) &&
		!query.excludedFilters.some((f) => f.key === 'type' && f.value === 'article');
	let provisional = false,
		answer = '',
		sources: AnswerSource[] = [],
		status = '',
		busy = false;
	$: rendered = citeAnswer(answer, sources);
	let controller: AbortController | undefined;
	let activeQuery = '';
	function stop() {
		controller?.abort();
		controller = undefined;
		busy = false;
	}
	onDestroy(stop);
	$: if (activeQuery && query.raw.trim() !== activeQuery) {
		stop();
		answer = '';
		sources = [];
		status = '';
		activeQuery = '';
	}
	async function ask() {
		stop();
		const request = new AbortController();
		controller = request;
		activeQuery = query.raw.trim();
		answer = '';
		sources = [];
		busy = true;
		status = 'Finding passages…';
		try {
			const response = await fetch('/api/search/ask', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ q: activeQuery }),
				signal: request.signal
			});
			if (!response.ok || !response.body)
				throw new Error(
					response.status === 429
						? 'Please wait a minute before asking again.'
						: 'Answers are temporarily unavailable. The search results below still work.'
				);
			const reader = response.body.getReader(),
				decoder = new TextDecoder();
			let buffer = '',
				finished = false;
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				if (controller !== request) return;
				buffer += decoder.decode(value, { stream: true });
				let boundary;
				while ((boundary = buffer.indexOf('\n\n')) >= 0) {
					const frame = buffer.slice(0, boundary);
					buffer = buffer.slice(boundary + 2);
					const event = frame.match(/^event: (.+)$/m)?.[1],
						raw = frame.match(/^data: (.+)$/m)?.[1];
					if (!raw) continue;
					const data = JSON.parse(raw);
					if (event === 'sources') {
						sources = data.sources;
						provisional = data.provisional;
						status = data.pending ? 'Looking for related passages…' : 'Reading the notebook…';
					}
					if (event === 'token') {
						answer += data.text;
						status = 'Writing an answer…';
					}
					if (event === 'done') {
						finished = true;
						status =
							data.status === 'complete'
								? 'Answer ready. Check the linked passages for context.'
								: data.status === 'empty'
									? 'No matching writing found. Try changing your filters or question.'
									: data.status === 'timeout'
										? 'The answer took too long. You can try again.'
										: 'Answers are temporarily unavailable. The search results below still work.';
					}
				}
			}
			if (!finished) throw new Error('The answer was interrupted. You can try again.');
		} catch (error) {
			if (controller === request && !request.signal.aborted)
				status = error instanceof Error ? error.message : 'Unable to answer right now.';
		} finally {
			if (controller === request) {
				busy = false;
				controller = undefined;
			}
		}
	}
</script>

{#snippet formatted(parts: AnswerPart[])}
	{#each parts as part, i (i)}{#if typeof part === 'string'}{part}{:else if 'tag' in part}<svelte:element
				this={part.tag}>{@render formatted(part.children)}</svelte:element
			>{:else}<a
				class="citation"
				href={part.url}
				target="_blank"
				rel="external noopener"
				aria-label={`Source ${part.number}, ${part.label}`}
				title={part.label + '\n' + part.previews.join('\n')}>[{part.number}]</a
			>{/if}{/each}
{/snippet}

<section class="assistant" aria-label="Ask the notebook" aria-busy={busy}>
	<div class="ask-row">
		<div>
			<h2>Ask the notebook</h2>
			<p>
				{writing
					? 'Uses only writing that matches your filters, with sources.'
					: 'Include Writing to ask a question. Recordings and pages have no article text.'}
			</p>
		</div>
		{#if busy}<button
				on:click={() => {
					stop();
					status = 'Stopped. You can ask again.';
				}}>Stop</button
			>{:else}<button disabled={!writing || !!query.error || !query.text.trim()} on:click={ask}
				>{answer ? 'Ask again' : 'Ask a question'} <span aria-hidden="true">↗</span></button
			>{/if}
	</div>
	{#if status}<p class="status" role="status">{status}</p>{/if}
	{#if answer}
		<div class="answer">
			{@render formatted(rendered.parts)}
		</div>
	{/if}
	{#if rendered.citations.length}
		<ol class="sources" aria-label="Matching passages">
			{#each rendered.citations as source (source.url)}
				<li>
					<details open>
						<summary>
							<span class="number">{provisional ? 'Keyword match' : `[${source.number}]`}</span>
							{source.label}
						</summary>
						{#each source.previews as preview (preview)}
							<p>{preview}</p>
						{/each}
						<a
							href={source.url}
							target="_blank"
							rel="external noopener"
							aria-label={'Read ' + source.label}>Read passage ↗</a
						>
					</details>
				</li>
			{/each}
		</ol>
	{/if}
</section>

<style>
	.assistant {
		margin-top: 24px;
		padding: 20px;
		border: 1px solid var(--page-border);
		border-radius: 12px;
		background: var(--page-surface);
	}
	.ask-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 16px;
	}
	h2 {
		margin: 0;
		font-family: var(--font-display);
		font-size: 25px;
		font-weight: 400;
	}
	p {
		margin: 5px 0 0;
		font-size: 13px;
		opacity: 0.75;
	}
	button {
		flex-shrink: 0;
		padding: 10px 14px;
		border: 1px solid currentColor;
		border-radius: 7px;
		color: var(--page-accent);
		background: transparent;
		font: inherit;
		font-size: 13px;
		cursor: pointer;
		min-height: 44px;
	}
	button:disabled {
		opacity: 0.45;
		cursor: default;
	}
	summary:focus-visible,
	button:focus-visible,
	a:focus-visible {
		outline: 2px solid currentColor;
		outline-offset: 4px;
	}
	.status {
		margin-top: 14px;
	}
	.answer {
		margin-top: 16px;
		font-family: var(--font-reading);
		font-size: 20px;
		line-height: 1.55;
		white-space: normal;
		overflow-wrap: anywhere;
	}
	.answer :global(p),
	.answer :global(ul),
	.answer :global(ol) {
		margin: 0.5em 0;
		color: inherit;
		font: inherit;
		opacity: 1;
	}
	.answer :global(ul),
	.answer :global(ol) {
		padding-inline-start: 1.4em;
	}
	.answer :global(ul) {
		list-style: disc;
	}
	.answer :global(ol) {
		list-style: decimal;
	}
	.answer :global(li + li) {
		margin-top: 0.35em;
	}
	.citation,
	.number {
		color: var(--page-accent);
		font: 600 0.8em/1.2 var(--font-display);
		font-variant-numeric: tabular-nums;
	}
	.citation {
		display: inline-block;
		padding: 3px;
		text-decoration: none;
	}
	.citation:hover,
	summary:hover {
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	.sources {
		list-style: none;
		margin: 16px 0 0;
		padding: 0;
		font-size: 14px;
		line-height: 1.5;
		overflow-wrap: anywhere;
	}
	.sources li {
		border-top: 1px solid var(--page-border);
	}
	summary {
		padding: 12px 0;
		cursor: pointer;
	}
	summary::marker {
		color: var(--page-accent);
	}
	.number {
		font-size: 1em;
		margin-inline: 4px;
	}
	details p {
		margin: 0 0 10px 20px;
		padding-inline-start: 12px;
		border-inline-start: 2px solid var(--page-border);
		font: 16px/1.5 var(--font-reading);
	}
	details a {
		display: inline-block;
		margin: 0 0 14px 34px;
		color: inherit;
		text-decoration-color: var(--page-accent);
		text-underline-offset: 3px;
	}
	@media (max-width: 520px) {
		.ask-row {
			align-items: flex-start;
			flex-direction: column;
			gap: 12px;
		}
		.assistant {
			padding: 16px;
		}
	}
</style>
