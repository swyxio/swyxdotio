<script lang="ts">
	import { tick, onDestroy } from 'svelte';
	import {
		completions,
		maxInput,
		suggestionContext,
		type ParsedQuery,
		type Vocabulary
	} from '$lib/search-filters';

	export let id: string;
	export let query: ParsedQuery;
	export let vocabulary: Vocabulary | undefined;
	/* eslint-disable no-unused-vars -- These parameters only describe TypeScript signatures. */
	type Edit = (value: string) => void;
	type KeyHandler = (event: KeyboardEvent) => void;
	type ValueRange = AbstractRange & { getBoundingClientRect(): DOMRect; disconnect(): void };
	type RangeInput = HTMLInputElement & {
		createValueRange?(start: number, end: number): ValueRange;
	};
	/* eslint-enable no-unused-vars */
	export let edit: Edit;
	export let input: HTMLInputElement;
	export let composing = false;
	export let resultId = '';
	export let onKey: KeyHandler | undefined = undefined;
	export let name: string | undefined = undefined;

	let caret = -1;
	let active = 0;
	let left = 0;
	let ranked: Vocabulary | undefined;
	let pending = false,
		failed = false;
	let timer: ReturnType<typeof setTimeout>;
	let request: AbortController | undefined;
	function cancel() {
		clearTimeout(timer);
		request?.abort();
	}
	onDestroy(cancel);
	function loadOptions(url: string) {
		cancel();
		ranked = undefined;
		failed = false;
		pending = !!url;
		if (!url) return;
		const controller = new AbortController();
		request = controller;
		timer = setTimeout(async () => {
			try {
				const response = await fetch(url, { signal: controller.signal });
				if (!response.ok) throw new Error();
				const options = await response.json();
				if (controller.signal.aborted) return;
				// A late count response must not move the option under the user's cursor.
				if (active === 0) ranked = options;
				if (!vocabulary)
					vocabulary = { years: options.years, tags: options.tags, sources: options.sources };
			} catch {
				if (!controller.signal.aborted) failed = true;
			} finally {
				if (!controller.signal.aborted) pending = false;
			}
		}, 120);
	}
	$: context = composing ? '' : suggestionContext(query, caret);
	$: loadOptions(context);
	$: menu = composing || caret < 0 ? undefined : completions(query, caret, ranked || vocabulary);
	$: listId = id + '-filters';
	$: if (input) input.setCustomValidity(query.error);

	// Each input owns its own ranges, including when the dialog opens over /search.
	function highlight(node: RangeInput, parsed: ParsedQuery) {
		if (!node.createValueRange || !CSS.highlights || !window.Highlight) return;
		const valid = new Highlight(),
			invalid = new Highlight();
		const key = id + '-valid',
			errorKey = id + '-invalid';
		CSS.highlights.set(key, valid);
		CSS.highlights.set(errorKey, invalid);
		function clear() {
			for (const group of [valid, invalid]) {
				for (const range of group) (range as ValueRange).disconnect();
				group.clear();
			}
		}
		async function update(next: ParsedQuery) {
			await tick();
			if (node.value !== next.raw || !node.isConnected) return;
			clear();
			for (const token of next.tokens) {
				(token.error ? invalid : valid).add(node.createValueRange!(token.start, token.end));
			}
		}
		update(parsed);
		return {
			update,
			destroy() {
				clear();
				CSS.highlights.delete(key);
				CSS.highlights.delete(errorKey);
			}
		};
	}
	function track() {
		caret = input.selectionStart === input.selectionEnd ? (input.selectionStart ?? -1) : -1;
		active = 0;
	}
	function change() {
		edit(input.value);
		track();
	}
	async function choose(index: number) {
		if (!menu) return;
		const { start, end, items, isKey } = menu;
		const suffix = input.value.slice(end);
		const replacement = items[index] + (!isKey && !suffix ? ' ' : '');
		input.setRangeText(replacement, start, end, 'end');
		input.focus();
		change();
		await tick();
		if (!isKey) caret = -1;
	}
	function keys(event: KeyboardEvent) {
		if (event.isComposing || composing) return;
		if (menu && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
			const { key } = event;
			if (key === 'Escape') {
				event.preventDefault();
				caret = -1;
				return;
			}
			if (key === 'ArrowDown' || key === 'ArrowUp') {
				event.preventDefault();
				active = (active + (key === 'ArrowDown' ? 1 : -1) + menu.items.length) % menu.items.length;
				document.getElementById(listId + '-' + active)?.scrollIntoView({ block: 'nearest' });
				return;
			}
			if (key === 'Tab' || (key === 'Enter' && !menu.isKey)) {
				event.preventDefault();
				void choose(active);
				return;
			}
		}
		onKey?.(event);
	}
	async function position(node: RangeInput, start: number) {
		await tick();
		if (!node.createValueRange || !node.isConnected || start >= node.value.length) return;
		const range = node.createValueRange(start, start + 1);
		left = Math.max(0, range.getBoundingClientRect().left - node.getBoundingClientRect().left);
		range.disconnect();
	}
	$: if (input && menu) void position(input, menu.start);
</script>

<div class="field" class:compact={!!onKey}>
	<input
		{id}
		{name}
		bind:this={input}
		value={query.raw}
		use:highlight={query}
		on:input={change}
		on:click={track}
		on:keyup={(event) => {
			if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) track();
		}}
		on:blur={() => (caret = -1)}
		on:keydown={keys}
		on:compositionstart={() => (composing = true)}
		on:compositionend={() => {
			composing = false;
			change();
		}}
		type="search"
		maxlength={maxInput}
		role="combobox"
		aria-label={onKey ? 'Search writing, talks, podcasts, and pages' : undefined}
		aria-autocomplete="list"
		aria-expanded={!!menu || !!onKey}
		aria-controls={menu ? listId : onKey ? 'site-search-options' : undefined}
		aria-activedescendant={menu ? listId + '-' + active : resultId || undefined}
		aria-invalid={!!query.error && !menu && !composing}
		aria-describedby={query.error && !menu && !composing ? id + '-error' : undefined}
		placeholder={onKey ? 'Search or add a filter…' : 'Try react type:podcast year:2019'}
		autocomplete="off"
		autocorrect="off"
		autocapitalize="none"
		spellcheck="false"
		enterkeyhint="search"
	/>
	{#if menu}
		<div
			id={listId}
			class="choices"
			role="listbox"
			aria-label="Search filters"
			style:--offset={left + 'px'}
		>
			{#each menu.items as item, index (item)}
				<button
					type="button"
					role="option"
					tabindex="-1"
					id={listId + '-' + index}
					aria-label={menu.counts ? item + ', ' + menu.counts[index] + ' results' : item}
					aria-selected={index === active}
					on:mousedown|preventDefault
					on:click={() => choose(index)}
				>
					<span>{item}</span>
					{#if menu.counts}<span class="count">{menu.counts[index]}</span>{/if}
					<kbd aria-hidden="true" class:muted={index !== active}>Tab</kbd>
				</button>
			{/each}
		</div>
	{/if}
	{#if failed}<div class="error" role="status">
			Suggestions unavailable. You can still type a filter.
		</div>{/if}
	{#if pending && !menu && query.error}
		<div class="error" role="status">Loading filters…</div>
	{:else if query.error && !menu && !composing}
		<div class="error" role="status" id={id + '-error'}>{query.error}</div>
	{/if}
</div>

<style>
	.field {
		position: relative;
		flex: 1;
		min-width: 0;
	}
	input {
		width: 100%;
		height: 48px;
		font: 400 16px var(--font-body);
		color: var(--page-text);
		background: var(--page-surface);
		border: 1px solid var(--page-border);
		border-radius: 6px;
		padding: 8px 12px;
	}
	.compact input {
		border: 0;
		background: transparent;
		padding: 0;
		outline: none;
	}
	:global(input::highlight(site-search-valid)),
	:global(input::highlight(full-search-valid)) {
		color: var(--page-accent);
		background-color: var(--page-accent-soft);
	}
	:global(input::highlight(site-search-invalid)),
	:global(input::highlight(full-search-invalid)) {
		text-decoration: underline wavy #dc5858;
	}
	.error {
		color: var(--page-text);
		font: 400 13px/1.4 var(--font-body);
		padding: 0 0 6px;
		overflow-wrap: anywhere;
	}
	.choices {
		position: absolute;
		top: calc(100% + 5px);
		z-index: 5;
		width: min(100%, 286px);
		left: min(var(--offset), max(0px, 100% - 286px));
		max-height: min(230px, 36dvh);
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 4px;
		background: var(--page-surface);
		color: var(--page-text);
		border: 1px solid var(--page-border);
		border-radius: 8px;
		box-shadow: 0 8px 24px #0002;
	}
	button {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		text-align: left;
		width: 100%;
		min-height: 44px;
		border: 0;
		padding: 8px 10px;
		background: transparent;
		font: 400 14px/1.4 var(--font-mono);
		color: inherit;
		border-radius: 4px;
		overflow-wrap: anywhere;
	}
	button[aria-selected='true'],
	button:hover {
		color: var(--page-accent);
		background: var(--page-accent-soft);
	}
	.count {
		margin-left: auto;
		font-variant-numeric: tabular-nums;
		color: var(--page-muted);
	}
	.muted {
		visibility: hidden;
	}
	kbd {
		font: 400 11px var(--font-mono);
		color: var(--page-muted);
	}
</style>
