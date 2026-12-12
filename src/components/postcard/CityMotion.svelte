<script lang="ts">
	export let scene: 'sf' | 'flight' | 'sg';
	export let returnTrip: boolean;
	const route = 'M178 151 C337 -60 392 90 545 62 S767 -32 947 146';
</script>

<svg
	class="motion"
	viewBox="0 0 1100 402"
	aria-hidden="true"
	fill="none"
	stroke-linecap="round"
	stroke-linejoin="round"
>
	{#if scene === 'flight'}
		<path
			class="trail"
			d={route}
			stroke="var(--pencil)"
			stroke-width="2.5"
			stroke-dasharray="3 10"
		/>
		<g class="plane" class:reverse={returnTrip} style:offset-path={"path('" + route + "')"}>
			<g transform={returnTrip ? 'scale(-1 1)' : undefined} stroke="#823326" stroke-width="2">
				<path d="M30 0 -23 -18 -13 0 -25 16Z" fill="#fff3d5" />
				<path d="M30 0 -13 0 -25 16Z" fill="#d47154" />
				<path d="M30 0 -8 5 -13 0Z" fill="#a74434" />
			</g>
		</g>
		<g transform="translate(526 264)">
			<g class="page" stroke="#8e5b26" stroke-width="2">
				<path d="M0 0 Q40 -42 77 -19 L56 -48 Q30 -62 -7 -39Z" fill="#fff6da" />
				<path d="M0 -10 Q39 -43 65 -30 M-2 -18 Q31 -50 59 -37" stroke="#da9a44" />
			</g>
		</g>
		<g transform="translate(550 210)">
			{#each [-68, 30, 110] as drift, i (drift)}
				<g
					class="note"
					style:--drift={drift + 'px'}
					style:animation-delay={i * 240 + 'ms'}
					fill={['#9c382d', '#244d65', '#a96b21'][i]}
				>
					<ellipse rx="10" ry="7" transform="rotate(-22)" />
					<path d="M6 0v-35q18 7 14 22q-1-9-11-10V0Z" />
				</g>
			{/each}
		</g>
	{:else if scene === 'sf'}
		<g class="traffic" fill="#fff4d5" stroke="#512b21" stroke-width="1.5">
			<path d="M0 -6h15v6H0zm3 0 3-5h6l3 5" />
			<path d="M-22 -5h12v5h-12Zm2 0 3-4h5l2 4" fill="#b94832" />
			<path d="M-57 -6h15v6h-15zm3 0 3-5h6l3 5" fill="#ddaa53" />
		</g>
		<path
			class="birds"
			d="M375 124q7 -6 13 2q5 -8 13 -6m-34 -14q6 -5 12 2q4 -8 11 -6"
			stroke="var(--pen)"
			stroke-width="3"
		/>
	{:else}
		<g class="lights" stroke="#fff6a2" stroke-width="5" stroke-dasharray="3 6">
			{#each [855, 905, 951] as x, i (x)}
				<path
					transform={'translate(' + x + ' ' + (181 - 10 * i) + ') skewX(3)'}
					d="M0 0v71m7-66v65m7-70v70m7-73v65"
				/>
			{/each}
		</g>
		<g class="bay" stroke="#d9a24f" stroke-width="3">
			<path d="M849 301h41m11 6h-31m12 6h25M911 325h64m11 6h-31m12 6h39M991 310h48m11 6h-31" />
		</g>
	{/if}
</svg>

<style>
	.motion {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		overflow: visible;
		pointer-events: none;
	}
	.plane,
	.traffic,
	.trail,
	.birds,
	.lights,
	.bay,
	.page,
	.note {
		opacity: 0;
		animation: appear 2s ease-in-out;
	}
	.plane {
		animation-name: appear, fly;
		offset-anchor: 0 0;
	}
	.plane.reverse {
		animation-direction: reverse;
	}
	.traffic {
		animation-name: appear, drive;
		animation-duration: 1.75s;
		animation-timing-function: linear;
	}
	.birds {
		animation-name: appear, soar;
	}
	.bay {
		animation-name: appear, shimmer;
	}
	.page {
		animation:
			appear 0.59s ease-in-out 3,
			turn 0.59s ease-in-out 3;
	}
	.note {
		animation-name: appear, rise;
		animation-duration: 1.36s;
	}
	@keyframes appear {
		15%,
		76% {
			opacity: 1;
		}
	}
	@keyframes fly {
		from {
			offset-distance: 0%;
		}
		to {
			offset-distance: 100%;
		}
	}
	@keyframes drive {
		from {
			transform: translate(91px, 182px) rotate(3deg);
		}
		to {
			transform: translate(342px, 195px) rotate(3deg);
		}
	}
	@keyframes shimmer {
		50% {
			transform: translateX(19px);
		}
	}
	@keyframes soar {
		to {
			transform: translate(90px, -54px);
		}
	}
	@keyframes turn {
		50% {
			transform: scaleX(0.14) skewX(12deg) scaleY(2);
		}
		to {
			transform: scaleX(-1);
		}
	}
	@keyframes rise {
		from {
			transform: scale(0.48);
		}
		to {
			transform: translate(var(--drift), -120px) rotate(20deg);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.motion * {
			animation: none;
		}
		.trail,
		.lights,
		.bay,
		.birds {
			opacity: 1;
		}
	}
</style>
