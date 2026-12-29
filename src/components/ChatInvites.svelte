<script>
	import { onDestroy } from 'svelte';
	import { OWNER_NICK } from '$lib/chat-nick';
	/** @type {import('$lib/presence-client').PresenceSummary} */
	export let presence;
	export let collapsed = true;
	export let enabled = true;
	/** @type {(id:string)=>boolean} */
	export let greet;
	/** @type {(nick:string,parent:string)=>void} */
	export let compose;

	/** @typedef {{kind:'meet'|'hello'|'preview'|'join', id:string, nick:string, text:string}} Invite */
	/** @type {Invite | null} */
	let current = null;
	let timer = 0;
	let cooldown = 0;
	let joined = false;
	let alone = false;
	let lastKey = '';
	let waved = false;
	let lastWaveTo = '';
	let waveUntil = 0;
	let returned = false;
	let waitForWave = false;
	/** @param {import('$lib/presence-client').PresenceSummary} state */
	function update(state) {
		if (!state.connected || state.hidden || lastKey !== state.pageKey) {
			alone = false;
			clear();
			lastKey = state.pageKey || '';
		}
		const readers = state.pages.find((p) => p.key === state.pageKey)?.readers || [];
		if (current?.kind === 'meet' || current?.kind === 'hello') {
			if (!readers.some((r) => r.id === current?.id && r.nick === current?.nick)) clear();
		}
		// The initial snapshot only changes the pill. Invite once if a reader actually joins.
		if (!joined && alone && readers.length && state.connected && !state.hidden) {
			joined = true;
			present({ kind: 'join', id: '', nick: '', text: 'Reading together' }, 6000);
		}
		alone = state.connected && !state.hidden && state.pageKey !== null && !readers.length;
	}
	$: update(presence);
	$: if (!enabled || !collapsed) {
		if (current && current.kind !== 'meet') clear();
	}

	function pause() {
		window.clearTimeout(timer);
		timer = 0;
	}
	function resume() {
		if (current && current.kind !== 'meet') {
			pause();
			timer = window.setTimeout(clear, 12000);
		}
	}
	function clear() {
		pause();
		current = null;
	}
	function dismiss() {
		clear();
		cooldown = Date.now() + 60_000;
	}
	/** @param {Invite} next @param {number} duration */
	function present(next, duration) {
		const returning = next.kind === 'hello' && next.id === lastWaveTo && Date.now() < waveUntil;
		if (next.kind !== 'meet') {
			if (current && !timer) return;
			if (
				!collapsed ||
				!enabled ||
				document.hidden ||
				presence.hidden ||
				!presence.connected ||
				current?.kind === 'meet' ||
				(Date.now() < cooldown && !returning)
			)
				return;
			if (next.kind === 'preview' && current?.kind === 'hello') return;
			if (next.kind !== 'join') cooldown = Date.now() + 30_000;
		}
		clear();
		returned = returning;
		current = next;
		waved = returned;
		waitForWave = false;
		if (duration) timer = window.setTimeout(clear, duration);
	}
	/** @param {string} id @param {string} spot */
	export function meet(id, spot) {
		const reader = presence.pages
			.find((p) => p.key === presence.pageKey)
			?.readers.find((r) => r.id === id);
		if (reader) present({ kind: 'meet', id, nick: reader.nick, text: spot }, 0);
	}
	/** @param {import('$lib/presence-client').PresenceFrame} frame */
	export function invite(frame) {
		if (frame.type === 'retract') {
			if (current?.kind === 'preview' && current.id === frame.id) clear();
		} else if (frame.type === 'preview')
			present({ kind: 'preview', id: frame.id, nick: frame.nick, text: frame.text }, 12000);
		else if (frame.type === 'hello') {
			const sender = presence.pages
				.find((p) => p.key === presence.pageKey)
				?.readers.find((r) => r.id === frame.id);
			if (sender && frame.id === lastWaveTo && Date.now() < waveUntil && current?.id === frame.id) {
				returned = true;
				return;
			}
			if (sender)
				present({ kind: 'hello', id: frame.id, nick: sender.nick, text: 'waved at you' }, 12000);
		}
	}
	function wave() {
		if (!current) return;
		waved = greet(current.id);
		waitForWave = !waved;
		if (waved) {
			lastWaveTo = current.id;
			waveUntil = Date.now() + 60_000;
		}
	}
	function start() {
		if (!current) return;
		const { kind, nick, id } = current;
		dismiss();
		compose(kind === 'preview' ? '' : nick, kind === 'preview' ? id : '');
	}
	onDestroy(() => clearTimeout(timer));
</script>

<svelte:window
	on:keydown={(event) => {
		if (current && event.key === 'Escape') {
			event.stopPropagation();
			dismiss();
		}
	}}
/>

{#if current}
	<div
		class="invitation"
		role="group"
		aria-label="Chat invitation"
		on:focusin={pause}
		on:pointerenter={pause}
		on:pointerleave={resume}
		on:focusout={resume}
	>
		<div role="status">
			{#if current.kind === 'join'}Someone’s reading with you.
			{:else}
				<strong class:owner={current.nick === OWNER_NICK}>{current.nick}</strong>
				{#if returned}
					waved back 👋
				{:else if current.kind === 'preview'}
					· {current.text}
				{:else if current.kind === 'hello'}
					waved at you 👋
				{:else}
					is reading {current.text}{/if}
			{/if}
			{#if waitForWave}
				Give it a few seconds before waving again.{/if}
		</div>
		<div class="options">
			{#if current.kind === 'hello' || current.kind === 'meet'}
				<button type="button" disabled={waved} on:click={wave}
					>{waved ? 'Waved 👋' : current.kind === 'hello' ? 'Wave back' : 'Wave'}</button
				>
			{/if}
			<button type="button" on:click={start}
				>{current.kind === 'preview' ? 'Reply in chat' : 'Say hi in chat'}</button
			>
			<button type="button" class="dismiss" aria-label="Dismiss invitation" on:click={dismiss}
				>×</button
			>
		</div>
	</div>
{/if}

<style>
	.invitation {
		position: fixed;
		right: max(0.75rem, env(safe-area-inset-right));
		bottom: calc(4rem + env(safe-area-inset-bottom));
		z-index: 75;
		width: min(18rem, calc(100vw - 1.5rem));
		padding: 0.7rem 0.9rem 0.25rem;
		color: var(--page-text);
		background: var(--page-surface);
		border: 1px solid var(--page-border);
		font: 400 0.85rem/1.45 var(--font-body);
		overflow-wrap: anywhere;
	}
	.options {
		display: flex;
		gap: 0.8rem;
		align-items: center;
	}
	button {
		font: 600 0.8rem/1.2 var(--font-body);
		color: var(--page-link);
		text-decoration: underline;
		cursor: pointer;
		min-height: 44px;
	}
	button:disabled {
		color: inherit;
		text-decoration: none;
	}
	.dismiss {
		margin-left: auto;
		text-decoration: none;
		font-size: 1.2rem;
		width: 2.3rem;
	}
	.owner {
		color: var(--page-link);
	}
</style>
