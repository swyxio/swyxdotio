<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import CityMotion from './postcard/CityMotion.svelte';

	const cities = [
		{ key: 'sf', name: 'San Francisco', zone: 'America/Los_Angeles', x: 257, y: 100 },
		{ key: 'sg', name: 'Singapore', zone: 'Asia/Singapore', x: 890, y: 75 }
	] as const;

	type Scene = 'sf' | 'flight' | 'sg';
	let clocks: { time: string; day: boolean; late: boolean }[] = [];
	let flipped = false;
	let seenBack = false;
	let scene: Scene | null = null;
	let returnTrip = true;
	let playCount = 0;
	let end: ReturnType<typeof setTimeout>;

	onMount(() => {
		const formatters = cities.map(
			({ zone }) =>
				new Intl.DateTimeFormat('en-GB', {
					timeZone: zone,
					hourCycle: 'h23',
					hour: '2-digit',
					minute: '2-digit'
				})
		);
		let timer: ReturnType<typeof setTimeout>;
		function tick() {
			const now = new Date();
			clocks = formatters.map((format) => {
				const [h, m] = format.format(now).split(':');
				const hour = Number(h);
				return {
					time: (hour % 12 || 12) + ':' + m + (hour < 12 ? ' am' : ' pm'),
					day: hour >= 7 && hour < 19,
					late: hour >= 15
				};
			});
			timer = setTimeout(tick, 60000 - (now.getTime() % 60000));
		}
		tick();
		return () => {
			clearTimeout(timer);
			clearTimeout(end);
		};
	});

	function play(next: Scene) {
		clearTimeout(end);
		scene = next;
		playCount++;
		if (next === 'flight') returnTrip = !returnTrip;
		end = setTimeout(() => (scene = null), 2050);
	}

	function flip() {
		seenBack = true;
		flipped = !flipped;
		scene = null;
		clearTimeout(end);
	}
</script>

<div class="postal" class:flipped>
	<div class="faces">
		<div class="postal-front" inert={flipped}>
			<div class="skyline">
				<div class="art">
					<svg
						class="sky"
						viewBox="0 0 1100 402"
						aria-hidden="true"
						fill="none"
						stroke-linecap="round"
					>
						<defs>
							<linearGradient id="post-sun" x2=".3" y2="1"
								><stop stop-color="#ffdf8c" /><stop
									offset=".9"
									stop-color="#e88347"
								/></linearGradient
							>
							<path
								id="post-cloud"
								d="M0 0h115m-91-6h61c-5-9-10-9-17-6-9-19-28-16-31-4-7-3-12 1-13 10ZM-16 5h56m31 0h19m-52-16q5-7 12-4"
							/>
						</defs>
						{#each cities as city, i (city.key)}
							{@const clock = clocks[i]}
							{#if clock}
								<g
									transform={'translate(' + city.x + ' ' + city.y + ')'}
									stroke="#ba7a3d"
									stroke-width="1.6"
								>
									{#if clock.day}
										<g transform={clock.late ? 'translate(0 26) scale(1.24)' : undefined}>
											<circle r="41" fill="url(#post-sun)" />
											<circle
												r="54"
												stroke-linecap="butt"
												stroke-width="13"
												stroke-dasharray="1.55 10.57"
												opacity=".7"
											/>
										</g>
									{:else}
										<path d="M15 -38A42 42 0 1 0 40 12A37 37 0 0 1 15 -38Z" fill="#f7dc97" />
										<path d="M-76 -5h14m-7-7v14M48 -26h17m-8-8v16M82 8h9m-4-5v10" />
									{/if}
								</g>
							{/if}
						{/each}
						<g stroke="var(--pen)" stroke-width="2" opacity=".36">
							<use href="#post-cloud" transform="translate(36 92) scale(.7)" />
							<use href="#post-cloud" transform="translate(226 132) scale(1.18)" />
							<use href="#post-cloud" transform="translate(746 155) scale(.74)" />
							<use href="#post-cloud" transform="translate(976 101) scale(.89)" />
						</g>
					</svg>
					<picture>
						<source media="(max-width: 600px)" srcset="/assets/personal/two-cities-small.webp" />
						<img
							src="/assets/personal/two-cities-postcard.webp"
							width="960"
							height="351"
							fetchpriority="high"
							alt="The Golden Gate Bridge and Marina Bay joined by an open book."
						/>
					</picture>
					{#key playCount}
						{#if scene}<CityMotion {scene} {returnTrip} />{/if}
					{/key}
				</div>
				<div class="places">
					{#each cities as city, i (city.key)}
						<button
							type="button"
							class="city-key"
							class:active={scene === city.key}
							disabled={!clocks.length}
							on:click={() => play(city.key)}
						>
							<span>{city.name}</span>
							<small>{clocks[i]?.time ?? ''}</small>
						</button>
						{#if i === 0}
							<button
								type="button"
								class="city-key city-book"
								class:active={scene === 'flight'}
								disabled={!clocks.length}
								on:click={() => play('flight')}
							>
								<span>
									<svg
										viewBox="0 0 24 24"
										aria-hidden="true"
										fill="none"
										stroke="currentColor"
										stroke-width="1.7"
										stroke-linejoin="round"
										><path d="M21.5 2.5 2 10l8 3 3 8 8.5-18.5ZM10 13 21.5 2.5" /></svg
									>
									{clocks.length ? 'Fly a plane' : 'Pacific'}
								</span>
								<small aria-hidden="true">✦ · · · · · ✦</small>
							</button>
						{/if}
					{/each}
				</div>
			</div>
			<svg
				class="stamp"
				aria-hidden="true"
				viewBox="0 0 162 87"
				fill="none"
				stroke="currentColor"
				stroke-width="1.4"
			>
				<defs>
					<path id="post-top" d="M86 42a31 31 0 1 1 62 0" />
					<path id="post-bottom" d="M80 42a37 37 0 0 0 74 0" />
				</defs>
				<circle cx="117" cy="42" r="40" /><circle cx="117" cy="42" r="27" /><circle
					cx="117"
					cy="42"
					r="24"
					stroke-width=".65"
				/>
				<g
					stroke="none"
					fill="currentColor"
					font-family="monospace"
					font-weight="600"
					font-size="10.5"
					letter-spacing="2"
				>
					<text
						><textPath href="#post-top" startOffset="50%" text-anchor="middle">SINGAPORE</textPath
						></text
					>
					<text
						><textPath href="#post-bottom" startOffset="50%" text-anchor="middle"
							>SAN FRANCISCO</textPath
						></text
					>
				</g>
				<path d="M101 47l32-17-11 26-6-10-15 1 11-5M116 46l17-16M116 46l-1 7 5-2" />
				<g stroke-width="1.9"
					><path id="post-cancel" d="M2 34c17-10 32 9 52-1s33 6 48-1" /><use
						href="#post-cancel"
						y="6"
					/><use href="#post-cancel" y="12" /><use href="#post-cancel" y="18" /></g
				>
			</svg>
		</div>
		<div id="postcard-guide" class="postal-back" inert={!flipped}>
			<div class="travel-note">
				<small>A day in Singapore</small>
				<strong>Before breakfast</strong>
				Walk the Henderson Waves bridge, then find kaya toast and soft-boiled eggs.
				<a href={resolve('/[slug]', { slug: 'sg-guide' })} class="guide-link"
					>Open city guide <span aria-hidden="true">→</span></a
				>
			</div>
			<div class="postage">
				<div class="vignette">
					{#if seenBack}<img
							src="/assets/literary/singapore-vignette.webp"
							width="240"
							height="240"
							alt=""
						/>{/if}
				</div>
				Singapore
			</div>
		</div>
	</div>
	{#if clocks.length}
		<button
			type="button"
			class="flip-card"
			on:click={flip}
			aria-expanded={flipped}
			aria-controls="postcard-guide"
		>
			{flipped ? 'back to the skyline' : 'flip postcard'}
			<svg
				aria-hidden="true"
				viewBox="0 0 39 26"
				fill="none"
				stroke="currentColor"
				stroke-width="1.85"
				stroke-linecap="round"
				><path d="M3 15c4-12 27-11 26-3-1 6-9 7-10 3-2-7 14-5 17 6m0 0-8-3m8 3 1-9" /></svg
			>
		</button>
	{:else}
		<a class="flip-card" href={resolve('/[slug]', { slug: 'sg-guide' })}>Open city guide →</a>
	{/if}
</div>

<style>
	.postal {
		position: relative;
		place-self: center;
		width: min(95%, 35rem);
		min-width: 0;
		margin: 4px 0 10px;
		transform: rotate(2.1deg);
		container-type: inline-size;
		color: var(--pen);
		font: 500 clamp(20px, 1.7vw, 28px)/1.08 var(--hand);
	}
	.faces {
		display: grid;
		perspective: 1400px;
	}
	/* Swap faces edge-on. This prevents mirrored text during WebKit's 3D compositing. */
	.postal-front,
	.postal-back {
		grid-area: 1 / 1;
		position: relative;
		min-width: 0;
		background: var(--paper);
		border: 1px solid var(--page-border);
		box-shadow:
			0 1px 2px var(--shade),
			0 7px 11px -6px var(--shade),
			0 14px 26px -14px var(--shade);
		transition:
			transform 0.36s ease-out 0.29s,
			visibility 0s 0.29s;
	}
	.postal-back,
	.flipped .postal-front {
		visibility: hidden;
		transform: rotateY(-90deg);
		transition:
			transform 0.29s ease-in,
			visibility 0s 0.29s;
	}
	.flipped .postal-front {
		transform: rotateY(90deg);
	}
	.flipped .postal-back {
		visibility: visible;
		transform: none;
		transition:
			transform 0.36s ease-out 0.29s,
			visibility 0s 0.29s;
	}
	.postal-front {
		padding: 6% 3.3% 2.6%;
		display: grid;
		align-items: center;
	}
	.postal-front::before {
		content: '';
		width: 28%;
		height: 13%;
		position: absolute;
		left: 35%;
		top: -6%;
		background:
			repeating-linear-gradient(94deg, #b7a16e0a 0 3px, #fff9d51a 3px 5px),
			color-mix(in srgb, var(--plaster) 42%, transparent);
		pointer-events: none;
		transform: rotate(-6.8deg);
		clip-path: polygon(
			1% 0,
			100% 0,
			99% 7%,
			100% 16%,
			98% 25%,
			100% 34%,
			99% 47%,
			100% 55%,
			98.8% 64%,
			100% 81%,
			99.1% 92%,
			100% 99%,
			0 100%,
			1% 91%,
			0 83%,
			1.6% 69%,
			0 62%,
			1.9% 51%,
			0 42%,
			1% 31%,
			0 25%,
			2% 15%,
			0 7%
		);
	}
	.stamp {
		position: absolute;
		pointer-events: none;
		width: 25%;
		max-width: 129px;
		right: 1.5%;
		top: 2.7%;
		transform: rotate(7deg);
		color: var(--pencil);
		opacity: 0.86;
	}
	.skyline,
	.art {
		position: relative;
	}
	.art img,
	.postage img {
		display: block;
		width: 100%;
		height: auto;
		background: transparent;
	}
	.art img {
		position: relative;
		pointer-events: none;
	}
	.sky {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		overflow: visible;
	}
	.places {
		display: grid;
		grid-template-columns: 1fr 1.06fr 1fr;
		align-items: start;
		margin-top: -3%;
		padding-top: 1.3%;
		border-top: 1px solid var(--page-border);
	}
	.city-key {
		display: flex;
		align-items: center;
		flex-direction: column;
		min-height: 45px;
		padding-top: 3px;
		font: 500 clamp(15px, 4.45cqw, 25px)/1.08 var(--hand);
		letter-spacing: -0.02em;
	}
	.city-key span {
		display: flex;
		gap: 5px;
		align-items: center;
		white-space: nowrap;
	}
	.city-key small {
		font: 500 11px/1.4 var(--font-mono);
		color: var(--page-muted);
		margin-top: 3px;
		min-height: 1.4em;
	}
	.city-key::before {
		content: '';
		position: absolute;
		inset: 0 auto 0 0;
		width: 33.33%;
	}
	.city-key:nth-child(2)::before {
		left: 33.33%;
	}
	.city-key:nth-child(3)::before {
		left: 66.66%;
	}
	.city-book {
		color: var(--pencil);
	}
	.city-book small {
		color: var(--page-gold);
		font-size: 10px;
	}
	.city-book svg {
		width: 16px;
	}
	.city-key:enabled:hover span,
	.city-key.active span,
	.flip-card:hover,
	.guide-link:hover {
		text-decoration: underline;
		text-underline-offset: 4px;
	}
	.flip-card {
		display: flex;
		gap: 8px;
		align-items: center;
		position: absolute;
		bottom: -48px;
		right: 2%;
		transform: rotate(-6.5deg);
		min-height: 44px;
		font: 500 clamp(21px, 5.5cqw, 24px)/1 var(--hand);
		color: var(--pen);
		text-decoration: none;
	}
	.flip-card svg {
		width: 34px;
	}
	.postal-back {
		display: grid;
		align-items: center;
		grid-template-columns: 1.42fr 1fr;
		gap: 4%;
		padding: 4% 5%;
		font-size: clamp(17px, 4.6cqw, 28px);
	}
	.travel-note {
		border-right: 1px solid var(--page-border);
		padding-right: 7%;
		min-width: 0;
	}
	.travel-note small {
		display: block;
		font: 650 clamp(9.5px, 2.5cqw, 11px)/1.4 var(--font-body);
		letter-spacing: 0.09em;
		text-transform: uppercase;
		color: var(--page-gold);
		margin-bottom: 0.75em;
	}
	.travel-note strong {
		display: block;
		font: 600 clamp(18px, 5.2cqw, 32px)/1.02 var(--font-display);
		letter-spacing: -0.03em;
		color: var(--page-text);
		margin-bottom: 0.35em;
	}
	.guide-link {
		color: var(--pencil);
		font: 600 clamp(12px, 3.45cqw, 14px)/1.3 var(--font-body);
		min-height: 44px;
		display: flex;
		align-items: center;
		gap: 6px;
		text-decoration: none;
	}
	.postage {
		text-align: center;
		transform: rotate(-6deg);
		color: var(--pencil);
	}
	.vignette {
		aspect-ratio: 1;
		width: 87%;
		margin: 0 auto 4px;
	}
	@container (max-width:400px) {
		.city-key small {
			font-size: 10px;
		}
		.city-book svg {
			display: none;
		}
		.postal-back {
			grid-template-columns: 1.6fr 1fr;
			gap: 3%;
			padding: 3.5% 4%;
		}
		.travel-note {
			padding-right: 3%;
		}
		.vignette {
			width: 100%;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.faces > div {
			transition: none !important;
		}
	}
</style>
