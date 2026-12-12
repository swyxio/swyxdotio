<script lang="ts">
	import { onDestroy } from 'svelte';
	import { resolve } from '$app/paths';
	import { onNavigate } from '$app/navigation';
	import { FEATURED_ESSAYS, thumbnail } from '$lib/featured-essays';

	export let selection: string;
	$: selected = FEATURED_ESSAYS.find((essay) => essay.href === selection) ?? FEATURED_ESSAYS[0];
	// Latent Space owns its article markup, so use the browser's text
	// fragment there. Locally, the server resolves a stable named anchor.
	function essayLink({ href, quote }: (typeof FEATURED_ESSAYS)[number], marked = false) {
		if (!href.startsWith('/'))
			return {
				href: href + (marked ? '#:~:text=' + encodeURIComponent(quote) : ''),
				rel: 'external'
			};
		return { href: resolve('/[slug]', { slug: href.slice(1) }) + (marked ? '#notebook-note' : '') };
	}

	// Crossing several rows on the way to the preview should not load every image.
	let hoverTimer: ReturnType<typeof setTimeout>;
	function cancelPreview() {
		clearTimeout(hoverTimer);
	}
	function preview(event: PointerEvent, href: string) {
		cancelPreview();
		if (event.pointerType === 'mouse') hoverTimer = setTimeout(() => (selection = href), 90);
	}
	onDestroy(cancelPreview);

	// Let SvelteKit own the URL, scroll restoration, focus, and navigation errors.
	// Only animate a direct opening when the matching art is already on screen.
	onNavigate((navigation) => {
		if (
			navigation.type !== 'link' ||
			navigation.to?.url.pathname !== selected.href ||
			navigation.to.url.hash ||
			!document.startViewTransition ||
			matchMedia('(prefers-reduced-motion: reduce)').matches
		)
			return;
		return new Promise<void>((resolve) => {
			document.startViewTransition(async () => {
				resolve();
				await navigation.complete;
			});
		});
	});
</script>

<div class="notebook-index" data-sveltekit-preload-data="tap">
	<ol>
		{#each FEATURED_ESSAYS as essay, i (essay.href)}
			<li>
				<a
					class="essay-card"
					class:chosen={selection === essay.href}
					{...essayLink(essay)}
					on:pointerenter={(event) => preview(event, essay.href)}
					on:pointerleave={cancelPreview}
					on:pointerdown={() => (selection = essay.href)}
					on:focus={() => (selection = essay.href)}
				>
					<span class="number" aria-hidden="true">
						{String(i + 1).padStart(2, '0')}
						{#if selection === essay.href}
							<svg viewBox="0 0 54 43" fill="none" stroke="currentColor" stroke-width="1.65">
								<path d="M43 8C24-3 1 12 3 27 5 42 41 44 49 23 55 8 34 1 20 8" />
							</svg>
						{/if}
					</span>
					<img
						class="thumb"
						src={thumbnail(essay.illustration)}
						width="54"
						height="54"
						loading="lazy"
						alt=""
					/>
					<span>
						<span class="category">{essay.category}</span>
						<span class="title">{essay.title}</span>
						{#if i === 0}
							<span class="start" aria-hidden="true">
								<svg viewBox="0 0 77 36" fill="none" stroke="currentColor" stroke-width="1.85"
									><path d="M75 6C52 34 37 1 5 25m9-16L3 26l19 1" /></svg
								>
								start here
							</span>
						{/if}
					</span>
					<span class="arrow" aria-hidden="true">{essay.href.startsWith('/') ? '→' : '↗'}</span>
				</a>
			</li>
		{/each}
	</ol>
	<div class="paper">
		<svg
			class="clip"
			aria-hidden="true"
			viewBox="0 0 24 58"
			fill="none"
			stroke="currentColor"
			stroke-linecap="round"
			stroke-width="2.6"
		>
			<path d="M21 42V12C21 0 3 0 3 12v34c0 11 13 11 13 0V13c0-6-8-6-8 0v21" />
		</svg>
		<a class="proof" {...essayLink(selected)}>
			<div class="art">
				<img src={selected.illustration} alt="" loading="lazy" width="240" height="210" />
				<span class="aside">
					<svg
						aria-hidden="true"
						viewBox="0 0 39 41"
						fill="none"
						stroke="var(--pencil)"
						stroke-width="2.2"><path d="m5 19 29-9L11 36 15 3l13 31L5 19" /></svg
					>
					{selected.note}
				</span>
			</div>
			<span class="category">{selected.category}</span>
			<h3>{selected.title}</h3>
			<span>Read essay <span aria-hidden="true">→</span></span>
		</a>
		<a class="passage" {...essayLink(selected, true)}>
			<q>{selected.quote}</q>
			<span>Find this line <span aria-hidden="true">→</span></span>
		</a>
	</div>
</div>

<style>
	img {
		background: transparent;
	}

	.notebook-index {
		display: grid;
		grid-template-columns: minmax(0, 1.32fr) minmax(0, 1fr);
		gap: clamp(2rem, 5vw, 4.5rem);
		align-items: start;
		margin-bottom: 3.3rem;
	}
	ol {
		--rule: color-mix(in srgb, var(--pen) 22%, transparent);
		padding: 0;
		margin: 0;
		border-top: 1px solid var(--rule);
		list-style: none;
	}
	li {
		border-bottom: 1px solid var(--rule);
	}
	a {
		text-decoration: none;
	}
	a:focus-visible {
		outline: 2px solid var(--pen);
		outline-offset: 3px;
	}
	.essay-card {
		display: grid;
		align-items: center;
		grid-template-columns: 47px 1fr 23px;
		min-height: clamp(47px, 5.9vh, 54px);
		padding: 9px 8px 9px 0;
		color: var(--page-text);
		font: 470 clamp(16px, 1.35vw, 20px)/1.35 var(--font-body);
		letter-spacing: -0.018em;
	}
	.number {
		position: relative;
		width: 33px;
		text-align: center;
		font: 500 12px/1 var(--font-mono);
		color: var(--page-muted);
	}
	.number svg {
		position: absolute;
		inset: 50% auto auto 50%;
		width: 39px;
		transform: translate(-50%, -50%) rotate(-7deg);
		stroke-dasharray: 156;
		animation: circle 0.35s ease-out;
	}
	@keyframes circle {
		from {
			stroke-dashoffset: 156;
		}
	}
	.chosen .number,
	.arrow {
		color: var(--pencil);
	}
	.arrow {
		font-size: 1.2rem;
		opacity: 0;
	}
	.chosen .arrow {
		opacity: 1;
	}
	.chosen .title {
		font-weight: 600;
		background: linear-gradient(178deg, transparent 32%, var(--marker) 33% 92%, transparent 94%);
		box-decoration-break: clone;
		-webkit-box-decoration-break: clone;
	}
	.start {
		display: inline-flex;
		vertical-align: middle;
		gap: 9px;
		align-items: center;
		color: var(--pen);
		font: 500 clamp(20px, 1.7vw, 24px)/1 var(--hand);
		transform: rotate(-6deg);
		margin-left: 18px;
	}
	.start svg {
		width: clamp(35px, 4vw, 59px);
	}
	.category {
		text-transform: uppercase;
		display: block;
		font: 650 11px/1.4 var(--font-body);
		letter-spacing: 0.085em;
		color: var(--page-gold);
	}
	.essay-card .category,
	.thumb {
		display: none;
	}
	.paper {
		position: sticky;
		top: 28px;
		margin: 0 14px 12px 3px;
		padding: 1.2rem clamp(20px, 2.1vw, 32px);
		transform: rotate(-1.6deg);
		background: var(--paper);
		box-shadow:
			0 1px 2px var(--shade),
			1px 5px 12px -5px var(--shade),
			0 11px 19px -13px var(--shade);
		border: 1px solid var(--page-border);
		outline: 1px solid var(--page-border);
		outline-offset: -8px;
		text-align: center;
	}
	.clip {
		position: absolute;
		width: 23px;
		top: -14px;
		left: 9%;
		transform: rotate(12deg);
		color: #996e3a;
		filter: drop-shadow(1px 2px 1px #3b292331);
	}
	.paper a {
		display: block;
		font: 600 0.88rem/1.4 var(--font-body);
	}
	.paper a:hover > span:last-child {
		text-decoration: underline;
		text-underline-offset: 4px;
	}
	.art {
		height: clamp(154px, 23vh, 218px);
		margin: 3px 0 10px;
		position: relative;
	}
	.art img {
		width: 60%;
		height: 100%;
		margin-left: 3%;
		object-fit: contain;
		view-transition-name: essay-art;
	}
	.aside {
		position: absolute;
		right: 0;
		width: 35%;
		top: 23%;
		font: 500 clamp(19px, 1.75vw, 25px)/1.05 var(--hand);
		color: var(--pen);
		transform: rotate(5deg);
		text-align: left;
		text-wrap: pretty;
	}
	.aside svg {
		width: 29px;
		margin-bottom: 6px;
	}
	h3 {
		font: 600 clamp(26px, 2.52vw, 37px)/1.03 var(--font-display);
		letter-spacing: -0.03em;
		color: var(--page-text);
		margin: 9px auto 14px;
		text-wrap: balance;
		view-transition-name: essay-title;
	}
	.paper .passage {
		border-top: 1px dashed var(--page-border);
		padding-top: 14px;
		margin-top: 18px;
		color: var(--page-muted);
		font-size: 0.79rem;
	}
	q {
		display: block;
		font: 500 clamp(20px, 1.8vw, 26px)/1.1 var(--hand);
		color: var(--pen);
		margin-bottom: 6px;
		text-wrap: balance;
	}
	:global(.dark) .art img,
	:global(.dark) .thumb {
		filter: drop-shadow(0 0 12px #ffd79033);
	}
	@media (max-width: 870px) {
		.notebook-index {
			display: block;
			margin-bottom: 2rem;
		}
		.paper,
		.number,
		.start {
			display: none;
		}
		.essay-card {
			grid-template-columns: 56px 1fr 18px;
			gap: 12px;
			min-height: 74px;
			padding: 9px 0;
			font-size: 1rem;
			letter-spacing: -0.02em;
		}
		.thumb {
			display: block;
			width: 54px;
			height: 54px;
			object-fit: contain;
		}
		.essay-card .category {
			display: block;
			font-size: 10px;
			margin-bottom: 3px;
		}
		.title {
			display: block;
			font-weight: 600;
		}
		.arrow {
			opacity: 1;
		}
		.chosen .title {
			background: none;

			view-transition-name: essay-title;
		}
		.chosen .thumb {
			view-transition-name: essay-art;
		}
		.essay-card:active {
			background: var(--page-row-hover);
		}
	}
</style>
