<script lang="ts">
	import { SEARCH_TYPES, COMMON_DESTINATIONS } from '$lib/site-search.js';
	import { onMount } from 'svelte';
	import SearchExamples from '../../components/SearchExamples.svelte';
	import SearchInput from '../../components/SearchInput.svelte';
	import {
		facets,
		facetKeys,
		formatQuery,
		parseQuery,
		queryParams,
		setFilter
	} from '$lib/search-filters';
	import { measureSearch, countLookup } from '$lib/search-timing';
	import { resolve } from '$app/paths';
	import { goto, afterNavigate, beforeNavigate } from '$app/navigation';
	import SearchAssistant from '../../components/SearchAssistant.svelte';
	export let data: import('./$types').PageData;
	let input: HTMLInputElement;
	let assistant: SearchAssistant;
	let filtersOpen = false;
	let askButton: HTMLButtonElement;
	let busy = false;
	let query = data.q;
	let enhanced = false;
	// Keep the native GET form usable before hydration. Once mounted the field
	// and the selects edit a single query, submitted as ordinary URL parameters.
	onMount(() => {
		query = formatQuery({ ...data, q: input.value });
		enhanced = true;
	});
	$: vocabulary = {
		years: data.years,
		tags: data.tags,
		sources: [...new Set([...data.sources, ...Object.keys(data.sourceCounts)])]
	};
	$: parsed = parseQuery(query, vocabulary);
	$: filters = enhanced ? parsed.filters : data;
	$: activeFilters = facetKeys.filter(
		(key) => filters[key] && !(key === 'type' && filters.type === 'all')
	).length;
	$: writing =
		['all', 'article'].includes(parsed.filters.type) &&
		!parsed.excludedFilters.some((f) => f.key === 'type' && f.value === 'article');
	$: choices = {
		type: SEARCH_TYPES,
		year: data.years.map((year) => [year, year]),
		tag: data.tags.map((tag) => [tag, tag]),
		source: data.sources.map((domain) => [
			domain,
			`${domain} (${data.sourceCounts[domain || ''] || 0})`
		])
	};
	let currentData = data;
	afterNavigate(({ from, to }) => {
		// Changing the order, switching pages or navigating back to the same
		// query doesn't represent another search.
		const sameQuery =
			from?.url.pathname === '/search' &&
			from.url.searchParams.get('q') === to?.url.searchParams.get('q');
		if (data.page === 1 && !data.unavailable && !sameQuery)
			countLookup(data, data.results, 'results');
		if (!data.q && !activeFilters) return;
		const measurement = measureSearch(data, 'results');
		if (data.results.length) measurement.visible();
		measurement.finish(
			data.unavailable ? 'error' : data.total ? 'ok' : 'empty',
			data.total,
			data.timing?.cache,
			data.mode,
			data.timing
		);
	});
	let navigationDraft: string | null = null;
	beforeNavigate(() => {
		navigationDraft = query;
	});
	$: if (data !== currentData) {
		// A completed earlier navigation must not overwrite a newer edit.
		const committed = formatQuery(data);
		const edited = navigationDraft !== null && query !== navigationDraft;
		if (!edited && committed !== formatQuery(currentData)) query = committed;
		currentData = data;
		navigationDraft = null;
		filtersOpen = false;
	}
	function changeOrder(order: string) {
		const params = queryParams(data);
		if (order !== 'relevance') params.set('sort', order);
		void goto(resolve('/search') + '?' + params);
	}
	function pageQuery(page: number) {
		const params = queryParams(data);
		if (data.sort !== 'relevance') params.set('sort', data.sort);
		params.set('page', String(page));
		return '?' + params;
	}
</script>

<svelte:head
	><title>{data.q ? `${data.q} — ` : ''}Search — swyx.io</title><meta
		name="robots"
		content="noindex"
	/></svelte:head
>
<div class="site-shell search-page">
	<form id="notebook-search" action="/search" method="get" role="search">
		<label class="sr-only" for="full-search">Search swyx.io</label>
		<div class="query-row">
			<SearchInput
				id="full-search"
				name={enhanced ? undefined : 'q'}
				bind:input
				query={parsed}
				{vocabulary}
				edit={(value) => (query = value)}
			/>
			{#if enhanced}<input type="hidden" name="q" value={parsed.q} />{/if}
			{#if filters.after}<input type="hidden" name="after" value={filters.after} />{/if}
			{#if filters.before}<input type="hidden" name="before" value={filters.before} />{/if}
			<button>Search</button>
		</div>
		{#if !query.trim()}<SearchExamples {input} />{/if}
	</form>
	<aside aria-label="Search options">
		{#if enhanced}
			<button
				class="toggle"
				aria-expanded={filtersOpen}
				aria-controls="search-facets"
				on:click={() => (filtersOpen = !filtersOpen)}
			>
				Filters{activeFilters ? ' (' + activeFilters + ')' : ''}
				<span aria-hidden="true">{filtersOpen ? '▴' : '▾'}</span>
			</button>
		{/if}
		<div class="facets" id="search-facets" class:collapsed={enhanced && !filtersOpen}>
			{#each facetKeys as key (key)}
				<label
					>{facets[key].label}
					<select
						form="notebook-search"
						name={key}
						value={filters[key]}
						on:change={(event) => (query = setFilter(parsed, key, event.currentTarget.value))}
					>
						{#if key !== 'type'}<option value="">{facets[key].empty}</option>{/if}
						{#each choices[key] as [value, label] (value)}
							<option {value}>{label}</option>
						{/each}
						{#if filters[key] && !choices[key].some(([value]) => value === filters[key])}
							<option value={filters[key]}>{filters[key]}</option>
						{/if}
					</select>
				</label>
			{/each}
		</div>
		{#if enhanced}
			<button
				class="ask"
				bind:this={askButton}
				disabled={busy || !writing || !!parsed.error || !parsed.text.trim()}
				aria-describedby={!writing ? 'writing-only' : undefined}
				on:click={() => {
					filtersOpen = false;
					assistant.ask();
				}}
			>
				Ask a question <span aria-hidden="true">↗</span>
			</button>
			{#if !writing}<p id="writing-only">Include Writing to ask a question.</p>{/if}
		{/if}
	</aside>
	<div class="results">
		<SearchAssistant
			bind:this={assistant}
			bind:busy
			query={parsed}
			on:close={() => askButton.focus()}
		/>
		<div class="result-header">
			<h1 class="result-count" aria-live="polite">
				<span class="sr-only">Search the notebook — </span>
				{#if data.unavailable}Search is temporarily unavailable. You can still open these common
					pages.
				{:else}{data.total}
					{data.total === 1 ? 'result' : 'results'}{data.q ? ` for “${data.q}”` : ''}{/if}
			</h1>
			{#if !data.unavailable}
				<label class="order"
					>Sort by
					<select
						form="notebook-search"
						name="sort"
						value={data.sort}
						on:change={(event) => changeOrder(event.currentTarget.value)}
					>
						<option value="relevance">Best match</option>
						<option value="newest">Newest first</option>
						<option value="oldest">Oldest first</option>
					</select>
				</label>
			{/if}
		</div>
		<ul class="complete-results">
			{#each data.unavailable ? COMMON_DESTINATIONS : data.results as result (result.id)}
				<li>
					<!-- Search destinations include external recordings and section links. -->
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
					<a href={result.url}>
						<span class="title">{result.title}</span>
						<span class="meta">{result.type}{result.year ? ` · ${result.year}` : ''}</span>
					</a>
					{#if result.section || result.snippet}
						<p>
							{#if result.section}<span class="section">↳ {result.section}</span>{/if}
							{#if result.snippetParts}{#each result.snippetParts as part}{#if part.matched}<mark
											>{part.text}</mark
										>{:else}{part.text}{/if}{/each}{:else}{result.snippet}{/if}
						</p>
					{/if}
				</li>
			{/each}
		</ul>
		{#if !data.unavailable}
			{#if !data.total}<p>Try a broader phrase or clear a filter.</p>{/if}
			{#if data.total > data.limit}<nav class="pagination" aria-label="Search pages">
					{#if data.page > 1}<a href={resolve('/search') + pageQuery(data.page - 1)}>← Previous</a
						>{/if}<span>Page {data.page} of {Math.ceil(data.total / data.limit)}</span
					>{#if data.page * data.limit < data.total}<a
							href={resolve('/search') + pageQuery(data.page + 1)}>Next →</a
						>{/if}
				</nav>{/if}
		{/if}
	</div>
</div>

<style>
	.search-page {
		--site-max-width: 1160px;
		display: grid;
		grid-template-columns: clamp(180px, 21%, 238px) minmax(0, 1fr);
		grid-template-rows: max-content 1fr;
		column-gap: clamp(20px, 3vw, 42px);
		padding-block: 24px;
	}
	form,
	.results {
		grid-column: 2;
		min-width: 0;
	}
	.query-row {
		display: flex;
		align-items: flex-start;
		gap: 10px;
	}
	aside {
		grid-area: 1 / 1 / 3 / 2;
		min-width: 0;
		padding-right: clamp(20px, 2.4vw, 32px);
		border-right: 1px solid var(--page-border);
	}
	.facets {
		display: grid;
		gap: 16px;
	}
	.facets label,
	#writing-only {
		font: 400 14px/1.4 var(--font-body);
		color: var(--page-muted);
		min-width: 0;
	}
	select,
	button {
		color: var(--page-text);
		background: var(--page-surface);
		border: 1px solid var(--page-border);
		border-radius: 6px;
		font: 400 16px var(--font-body);
		min-height: 44px;
		padding: 8px 12px;
	}
	select {
		display: block;
		width: 100%;
		margin-top: 5px;
	}
	button {
		color: var(--page-accent);
		font-weight: 600;
		cursor: pointer;
	}
	.query-row button {
		min-height: 48px;
		padding-inline: 20px;
	}
	.toggle {
		display: none;
	}
	.ask {
		background: transparent;
		border-color: currentColor;
		margin-top: 24px;
		font-size: 15px;
	}
	button:disabled {
		opacity: 0.55;
		cursor: default;
	}
	button:enabled:hover {
		background: var(--page-accent-soft);
	}
	#writing-only {
		margin-top: 8px;
	}
	.result-header {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: space-between;
		gap: 0 12px;
	}
	.order {
		display: flex;
		align-items: baseline;
		gap: 6px;
		font-size: 14px;
		color: var(--page-muted);
		white-space: nowrap;
	}
	.order select {
		width: auto;
		margin: 0;
		padding-inline: 6px;
		border: 0;
		background: transparent;
		cursor: pointer;
		color: var(--page-text);
	}
	.result-count {
		font: 400 14px/1.45 var(--font-body);
		color: var(--page-muted);
		margin: 12px 0 4px;
		overflow-wrap: anywhere;
	}
	.complete-results {
		list-style: none;
		padding: 0;
		margin: 0;
	}
	.complete-results li {
		position: relative;
		border-bottom: 1px solid var(--page-border);
		padding-block: 12px;
		overflow-wrap: anywhere;
	}
	.complete-results a {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 16px;
		color: var(--page-text);
		text-decoration: none;
	}
	.title {
		font: 600 22px/1.25 var(--font-display);
	}
	.complete-results a::after {
		content: '';
		position: absolute;
		inset: 0;
	}
	.complete-results a:focus-visible::after {
		outline: 2px solid var(--page-accent);
		outline-offset: 2px;
	}
	.complete-results a:hover .title {
		color: var(--page-accent);
	}
	.meta {
		flex: none;
		font: 400 13px/1.4 var(--font-mono);
		color: var(--page-muted);
	}
	.complete-results p {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow: hidden;
		margin: 3px 0 0;
		font: 400 17px/1.4 var(--font-reading);
	}
	.section {
		color: var(--page-muted);
		font-style: italic;
		margin-right: 0.5em;
	}
	.pagination {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		margin-top: 24px;
	}
	.pagination a {
		display: flex;
		align-items: center;
		min-height: 44px;
	}
	.pagination span {
		font-size: 13px;
		color: var(--page-muted);
	}
	@media (max-width: 760px) {
		.search-page {
			display: block;
			padding-block: 16px;
		}
		aside {
			display: flex;
			align-items: center;
			flex-wrap: wrap;
			justify-content: space-between;
			gap: 10px;
			margin-top: 10px;
			padding: 0;
			border: none;
		}
		.toggle {
			display: block;
			color: var(--page-text);
			font-size: 15px;
		}
		.ask,
		#writing-only {
			margin: 0;
		}
		.facets {
			order: 1;
			width: 100%;
			grid-template-columns: repeat(2, minmax(0, 1fr));
			gap: 10px;
		}
		.facets.collapsed {
			display: none;
		}
		.query-row button {
			padding-inline: 12px;
		}
		.title {
			font-size: 20px;
		}
		.complete-results p {
			font-size: 16px;
		}
	}
	@media (max-width: 540px) {
		.complete-results a {
			display: grid;
			gap: 2px;
		}
		.complete-results li {
			padding-block: 10px;
		}
	}
</style>
