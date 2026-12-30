<script lang="ts">
	import { SvelteMap } from 'svelte/reactivity';
	import { measureSearch, countLookup } from '$lib/search-timing';
	import { onMount, tick } from 'svelte';
	import { goto, afterNavigate } from '$app/navigation';
	import { SEARCH_TYPES, COMMON_DESTINATIONS, commonMatches } from '$lib/site-search.js';
	import type { SearchResult } from '$lib/site-search.js';
	import SearchExamples from './SearchExamples.svelte';
	import SearchInput from './SearchInput.svelte';
	import { parseQuery, setFilter, type ParsedQuery, type Vocabulary } from '$lib/search-filters';
	import { localTitles, loadTitles, matchTitles, type SearchTitle } from '$lib/search-titles';
	export let onClose: () => void;
	export let openedAt: number;
	export let generation = '';
	let openMs: number | undefined;
	let dialog: HTMLDialogElement;
	let input: HTMLInputElement;
	let resultArea: HTMLDivElement;
	let query = '';
	let vocabulary: Vocabulary | undefined;
	let titles: SearchTitle[] = localTitles();
	let selectedId = '';
	let selected = 0;
	let results: SearchResult[] = [];
	let loading = false;
	let failed = false;
	let total = 0;
	let composing = false;
	let timer: ReturnType<typeof setTimeout>;
	let request: AbortController | undefined;
	let revision = 0;
	let measurement: ReturnType<typeof measureSearch> | undefined;
	// Per-open only. Backspacing and toggling a filter can restore a completed list synchronously.
	const recent = new SvelteMap<string, { results: SearchResult[]; total: number; at: number }>();
	$: parsed = parseQuery(query, vocabulary);
	$: type = parsed.filters.type;
	$: url = '/search?' + parsed.params;
	$: searchable = !parsed.error && (parsed.tokens.length > 0 || parsed.q.length >= 2);
	$: update(parsed, composing, searchable);
	$: common = parsed.tokens.length ? [] : commonMatches(parsed.q, type);
	$: quick = composing || (!loading && !failed) ? [] : matchTitles(titles, parsed);
	$: if (quick.length && loading) measurement?.visible();
	$: fallback = failed && !quick.length;
	$: suggestions = fallback
		? COMMON_DESTINATIONS
		: loading || failed
			? quick
			: searchable
				? results
				: common;
	$: selected = selectedId
		? suggestions.findIndex((item) => item.id === selectedId)
		: fallback
			? -1
			: 0;
	function update(search: ParsedQuery, isComposing: boolean, shouldSearch: boolean) {
		clearTimeout(timer);
		request?.abort();
		measurement = undefined;
		revision++;
		results = [];
		total = 0;
		selectedId = '';
		failed = false;
		loading = shouldSearch;
		if (resultArea) resultArea.scrollTop = 0;
		if (!loading || isComposing) return;
		const version = revision;
		const params = search.params + '&limit=8';
		const metric = (measurement = measureSearch({ q: search.q, ...search.filters }));
		metric.opened(openMs);
		openMs = undefined;
		const saved = recent.get(params);
		if (saved && performance.now() - saved.at < 15000) {
			results = saved.results;
			total = saved.total;
			loading = false;
			metric.visible();
			metric.finish(total ? 'ok' : 'empty', total, 'memory');
			return;
		}
		timer = setTimeout(async () => {
			request = new AbortController();
			try {
				metric.dispatch();
				const response = await fetch(`/api/search?${params}`, { signal: request.signal });
				metric.headers();
				if (!response.ok) throw new Error('Search unavailable');
				const data = await response.json();
				metric.downloaded(response);
				if (version !== revision) return;
				// Add snippets without moving the first title or redirecting it to a section.
				results = data.results;
				const first = quick[0];
				const index = results.findIndex((item) => item.id === first?.id);
				// Preserve a local destination even when the remote top eight omit it.
				// Constraints that require the body already suppress quick matches.
				if (first && index < 0 && data.total > 0) {
					results = [first, ...results.slice(0, 7)];
				} else if (index >= 0) {
					const [match] = results.splice(index, 1);
					results.unshift({ ...match, url: first.url });
				}
				total = data.total;
				if (recent.size >= 8) recent.delete(recent.keys().next().value!);
				recent.set(params, { results, total, at: performance.now() });
				if (results.length) metric.visible();
				// Include the Svelte DOM commit before measuring the complete list.
				loading = false;
				await tick();
				if (version === revision)
					metric.finish(total ? 'ok' : 'empty', total, data.timing?.cache, data.mode, data.timing);
			} catch (error) {
				if (
					version === revision &&
					!(error instanceof DOMException && error.name === 'AbortError')
				) {
					failed = true;
					metric.finish('error', quick.length);
				}
			} finally {
				if (version === revision) loading = false;
			}
		}, 80);
	}
	function chooseType(next: string) {
		query = setFilter(parsed, 'type', next) + (next === 'all' ? '' : ' ');
		input.focus();
	}
	async function keys(event: KeyboardEvent) {
		if (event.isComposing || composing) return;
		if (event.key === 'Escape') {
			event.preventDefault();
			dialog.close();
			return;
		}
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			if (!suggestions.length) return;
			const next =
				selected < 0
					? event.key === 'ArrowDown'
						? 0
						: suggestions.length - 1
					: (selected + (event.key === 'ArrowDown' ? 1 : -1) + suggestions.length) %
						suggestions.length;
			selectedId = suggestions[next].id;
			await tick();
			document
				.getElementById(`site-search-option-${selected}`)
				?.scrollIntoView({ block: 'nearest' });
		} else if (event.key === 'Enter') {
			event.preventDefault();
			if (parsed.error) {
				input.reportValidity();
				return;
			}
			if (suggestions[selected]) {
				// Use normal link navigation for both local pages and external recordings.
				document.getElementById(`site-search-option-${selected}`)?.click();
				return;
			}
			await goto(url);
		}
	}
	function backdrop(event: MouseEvent) {
		if (event.target !== dialog) return;
		const r = dialog.getBoundingClientRect();
		if (
			event.clientX < r.left ||
			event.clientX > r.right ||
			event.clientY < r.top ||
			event.clientY > r.bottom
		)
			dialog.close();
	}
	// Let the router commit the new results before removing the active link
	// and restoring focus. Closing during link dispatch can crash Chromium.
	afterNavigate(({ from }) => {
		if (from && dialog?.open) dialog.close();
	});
	onMount(() => {
		void loadTitles(generation).then((items) => {
			titles = items;
		});
		dialog.showModal();
		input.focus();
		openMs = performance.now() - openedAt;
		return () => {
			clearTimeout(timer);
			measurement?.finish('early', quick.length);
			revision++;
			request?.abort();
		};
	});
</script>

<dialog
	bind:this={dialog}
	class="search-dialog"
	aria-labelledby="site-search-title"
	on:close={onClose}
	on:click={backdrop}
>
	<div class="search-top">
		<h2 id="site-search-title">Search swyx.io</h2>
		<button class="close" aria-label="Close search" on:click={() => dialog.close()}>✕</button>
	</div>
	<div class="search-input-wrap">
		<span aria-hidden="true">⌕</span>
		<SearchInput
			id="site-search"
			bind:input
			query={parsed}
			bind:vocabulary
			bind:composing
			edit={(value) => (query = value)}
			onKey={keys}
			resultId={suggestions[selected] ? `site-search-option-${selected}` : ''}
		/>
	</div>
	<div class="search-types" aria-label="Search content types">
		{#each SEARCH_TYPES as [value, label]}<button
				class:chosen={type === value}
				aria-pressed={type === value}
				on:click={() => chooseType(value)}>{label}</button
			>{/each}
	</div>
	<div class="search-results" bind:this={resultArea}>
		{#if !query.trim()}<SearchExamples {input} />{/if}
		<p class="search-status" role="status">
			{#if failed}
				{quick.length
					? 'Title matches · Full search unavailable'
					: 'Search is temporarily unavailable. Showing common pages.'}
			{:else if parsed.error}
				Edit the filter to continue.
			{:else if loading}
				{quick.length ? 'Title matches · Searching full text…' : 'Searching the catalog…'}
			{:else if searchable}
				{total} catalog {total === 1 ? 'match' : 'matches'}
			{:else}
				Common destinations
			{/if}
		</p>
		<div
			id="site-search-options"
			role="listbox"
			aria-label={searchable && !fallback ? 'Search results' : 'Common destinations'}
		>
			{#each suggestions as result, i (result.id)}
				<a
					id={`site-search-option-${i}`}
					class="search-result"
					class:selected={selected === i}
					role="option"
					aria-selected={selected === i}
					tabindex="-1"
					href={result.url}
					on:click={() => {
						if (searchable && !fallback)
							countLookup({ q: parsed.q, ...parsed.filters }, titles, 'dialog');
						dialog.close();
					}}
				>
					<span class="result-title">{result.title}</span><span class="result-meta"
						>{result.type}{result.year ? ` · ${result.year}` : ''}</span
					>
					{#if result.snippet}<span class="result-snippet"
							>{#if result.snippetParts}{#each result.snippetParts as part}{#if part.matched}<mark
											>{part.text}</mark
										>{:else}{part.text}{/if}{/each}{:else}{result.snippet}{/if}</span
						>{/if}
					{#if result.section}<span class="result-meta">↳ {result.section}</span>{/if}
				</a>
			{/each}
		</div>
		{#if !parsed.error && !loading && !failed && !suggestions.length}
			<p class="search-empty">
				{searchable
					? 'No matches. Try a broader phrase or another content type.'
					: 'Type at least two characters to search this content type.'}
			</p>
		{/if}
	</div>
	<div class="search-bottom">
		<span class="keyboard-help">↑ ↓ to browse · Enter to open · Esc to close</span>
		{#if !parsed.error}<a class="all-results" href={url}
				>All results <span aria-hidden="true">→</span></a
			>{/if}
	</div>
</dialog>

<style>
	.search-dialog {
		width: min(680px, calc(100% - 32px));
		max-height: min(720px, calc(100dvh - 48px));
		max-width: none;
		margin: 24px auto;
		padding: 0;
		border: 1px solid var(--page-border);
		border-radius: 12px;
		background: var(--page-surface);
		color: var(--page-text);
		box-shadow: 0 20px 80px #0004;
	}
	.search-dialog[open] {
		display: flex;
		flex-direction: column;
	}
	.search-dialog::backdrop {
		background: #11152399;
		backdrop-filter: blur(4px);
	}
	:global(body:has(.search-dialog[open])) {
		overflow: hidden;
	}
	.search-top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 8px 16px;
		gap: 12px;
	}
	.search-top h2 {
		font: 600 22px/1.3 var(--font-display);
		margin: 0;
	}
	button {
		font-family: var(--font-body);
	}
	.close {
		min-width: 44px;
		min-height: 44px;
		border: 0;
		border-radius: 6px;
		background: transparent;
		color: var(--page-muted);
	}
	.search-input-wrap {
		display: flex;
		align-items: center;
		gap: 8px;
		margin: 0 16px;
		border: 1px solid var(--page-border);
		border-radius: 6px;
		padding: 0 12px;
		background: var(--page-bg);
	}
	.search-input-wrap:focus-within {
		outline: 2px solid var(--page-accent);
		outline-offset: 2px;
	}
	.search-input-wrap > span {
		font-size: 26px;
		color: var(--page-muted);
	}
	.search-dialog:has(:global(#site-search-filters)) {
		min-height: min(400px, calc(100dvh - 48px));
	}

	.search-dialog:has(:global(#site-search-filters)) .search-status {
		visibility: hidden;
	}
	.search-types {
		display: flex;
		flex-shrink: 0;
		overflow-x: auto;
		gap: 6px;
		padding: 12px 16px;
		scrollbar-width: none;
	}
	.search-types::-webkit-scrollbar {
		display: none;
	}
	.search-types button {
		white-space: nowrap;
		min-height: 44px;
		padding: 6px 12px;
		border: 1px solid var(--page-border);
		border-radius: 6px;
		background: transparent;
		color: var(--page-muted);
		font-size: 13px;
	}
	.search-types button.chosen {
		background: var(--page-accent-soft);
		border-color: var(--page-accent);
		color: var(--page-accent);
	}
	.search-results {
		overflow-y: auto;
		overscroll-behavior: contain;
		min-height: 0;
		flex: 1;
		padding: 0 12px 12px;
	}
	.search-status,
	.search-empty {
		color: var(--page-muted);
		font: 400 13px/1.5 var(--font-body);
		padding: 4px 8px;
		margin: 0 0 8px;
	}
	.search-result {
		display: grid;
		grid-template-columns: 1fr auto;
		gap: 4px 12px;
		min-height: 56px;
		padding: 12px;
		border-radius: 6px;
		color: var(--page-text);
		text-decoration: none;
	}
	.search-result.selected,
	.search-result:hover {
		background: var(--page-accent-soft);
	}
	.result-title {
		font: 600 18px/1.3 var(--font-display);
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.result-meta {
		font: 400 11px/1.5 var(--font-mono);
		color: var(--page-muted);
	}
	.result-snippet {
		grid-column: 1/-1;
		color: var(--page-muted);
		font: 400 13px/1.5 var(--font-body);
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}
	.search-bottom {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		border-top: 1px solid var(--page-border);
		padding: 8px 16px;
		flex-shrink: 0;
	}
	.keyboard-help {
		font: 400 11px var(--font-mono);
		color: var(--page-muted);
	}
	.all-results {
		display: inline-flex;
		gap: 12px;
		align-items: center;
		justify-content: center;
		min-height: 44px;
		color: var(--page-accent);
		font: 600 14px var(--font-body);
	}
	@media (max-width: 600px) {
		.search-dialog {
			width: calc(100% - 16px);
			margin: 8px auto;
			max-height: calc(100dvh - 16px);
		}
		.keyboard-help {
			display: none;
		}
		.search-bottom {
			justify-content: flex-end;
		}
		.result-meta {
			font-size: 10px;
		}
	}
	@media (max-height: 450px) {
		.search-top {
			padding-block: 0;
		}
		.search-types {
			padding-block: 4px;
		}
		.search-bottom {
			padding-block: 0;
		}
	}
</style>
