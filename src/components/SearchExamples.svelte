<script lang="ts">
	import { examples, filterKeys } from '$lib/search-filters';
	export let input: HTMLInputElement;
	function insert(value: string) {
		input.focus();
		input.setRangeText(value, 0, input.value.length, 'end');
		input.dispatchEvent(new Event('input', { bubbles: true }));
	}
</script>

<div class="starters">
	<div>
		<span>Filter</span>
		{#each filterKeys as key (key)}
			<button type="button" on:click={() => insert(key + ':')}>{key}:</button>
		{/each}
	</div>
	<div>
		<span>Try</span>
		{#each examples as value (value)}
			<button type="button" on:click={() => insert(value)}>{value}</button>
		{/each}
	</div>
</div>

<style>
	.starters {
		color: var(--page-muted);
		margin: 8px 0 12px;
		font: 400 12px/1.4 var(--font-body);
	}
	.starters > div {
		display: flex;
		align-items: center;
		gap: 2px;
		padding-left: 44px;
		flex-wrap: wrap;
	}
	span {
		width: 42px;
		margin-left: -44px;
	}
	button {
		font: 400 12px var(--font-mono);
		border: none;
		border-radius: 5px;
		background: transparent;
		color: var(--page-accent);
		min-height: 32px;
		padding: 4px 7px;
	}
	button:hover,
	button:focus-visible {
		background: var(--page-accent-soft);
	}
	@media (pointer: coarse) {
		button {
			min-height: 44px;
		}
	}
</style>
