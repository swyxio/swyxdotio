<script lang="ts">
	import { resolve } from '$app/paths';
	import { featuredEssay } from '$lib/featured-essays';
	import { onMount } from 'svelte';
	const letters = [
		'upload',
		'part-time-creator-manifesto',
		'create-luck',
		'cloudflare-go',
		'sg-guide'
	]
		.map(featuredEssay)
		.filter((essay) => essay !== undefined);
	let index = 0;
	let ready = false;
	onMount(() => {
		ready = true;
	});
	$: letter = letters[index];
</script>

<details>
	<summary>
		<img
			loading="lazy"
			width="184"
			height="123"
			alt=""
			src="/assets/literary/thumbs/messenger-bird.webp"
		/>
		<span class="open">open a letter ↝</span><span class="close">fold it away ↝</span>
	</summary>
	<div class="letter">
		<small>From the archive</small>
		<div aria-live="polite" aria-atomic="true">
			<h3>{letter.title}</h3>
			<p>{letter.description}</p>
		</div>
		<a href={resolve('/[slug]', { slug: letter.href.slice(1) })}>Read the essay →</a>
		{#if ready}<button type="button" on:click={() => (index = (index + 1) % letters.length)}
				>Another letter</button
			>{/if}
	</div>
</details>

<style>
	details {
		border: 0;
		padding: 0;
		margin: 1.5rem auto 2rem;
		text-align: center;
	}
	summary {
		list-style: none;
		cursor: pointer;
		display: inline-flex;
		align-items: center;
		flex-direction: column;
		font: 500 23px/1 var(--hand);
		color: var(--pen);
		transform: rotate(-5deg);
		padding: 0.5rem;
	}
	summary::-webkit-details-marker {
		display: none;
	}
	summary:hover,
	a:hover,
	button:hover {
		text-decoration: underline;
		text-underline-offset: 4px;
	}
	img {
		background: transparent;
		width: 184px;
		height: auto;
		transition: transform 0.36s ease;
	}
	summary:hover img {
		transform: translateY(-5px) rotate(5deg);
	}
	.close,
	details[open] .open {
		display: none;
	}
	details[open] .close {
		display: block;
	}
	.letter {
		max-width: 26rem;
		text-align: left;
		padding: 1.5rem 2rem 1rem;
		margin: 1.25rem auto;
		background: var(--paper);
		border: 1px solid var(--page-border);
		box-shadow: 1px 5px 12px -5px var(--shade);
		transform: rotate(-1deg);
	}
	small {
		color: var(--page-gold);
		font: 600 0.72rem/1.4 var(--font-body);
		text-transform: uppercase;
		letter-spacing: 0.1em;
	}
	h3 {
		font: 600 1.8rem/1.12 var(--font-display);
		margin: 9px 0;
	}
	p {
		font-size: 0.94rem;
		margin: 0 0 6px;
	}
	a,
	button {
		display: inline-flex;
		align-items: center;
		min-height: 44px;
		text-decoration: none;
		font: 600 0.88rem/1.3 var(--font-body);
		margin-right: 0.8rem;
	}
	button {
		color: var(--pen);
	}
	@media (min-width: 761px) {
		details[open] {
			display: grid;
			grid-template-columns: 13rem minmax(0, 26rem);
			align-items: center;
			justify-content: center;
			gap: 2rem;
		}
		.letter {
			margin: 0;
		}
	}
</style>
