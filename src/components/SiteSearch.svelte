<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { loadTitles, warmTitles } from '$lib/search-titles';
	export let generation = '';
	let Dialog: typeof import('./SearchDialog.svelte').default | undefined;
	let opened = false;
	let launching = false;
	let openedAt = 0;
	let origin: HTMLElement | null = null;
	export async function open() {
		if (
			opened ||
			launching ||
			document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')
		)
			return;
		launching = true;
		openedAt = performance.now();
		void loadTitles(generation);
		origin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		try {
			Dialog = (await import('./SearchDialog.svelte')).default;
			opened = true;
			await tick();
		} catch {
			await goto('/search');
		} finally {
			launching = false;
		}
	}
	function close() {
		opened = false;
		origin?.focus({ preventScroll: true });
	}
	onMount(() => warmTitles(generation));
	onMount(() => {
		const root = document.documentElement;
		const launch = () => {
			delete root.dataset.pendingSearch;
			void open();
		};
		window.addEventListener('swyx:open-search', launch);
		root.dataset.searchReady = '';
		if ('pendingSearch' in root.dataset) launch();
		return () => {
			delete root.dataset.searchReady;
			window.removeEventListener('swyx:open-search', launch);
		};
	});
</script>

{#if opened && Dialog}<svelte:component
		this={Dialog}
		{openedAt}
		{generation}
		onClose={close}
	/>{/if}
