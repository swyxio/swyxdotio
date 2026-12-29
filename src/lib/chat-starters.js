// Keep only genuinely better questions here. Other essays use their own
// headings, so publishing a post needs no chat metadata or generation step.
const intro = { label: '👋 intro', text: "hey everyone, i'm from ___ 👋" };
const general = [
	intro,
	{ label: 'reading', text: "I'm reading ___" },
	{ label: 'recommend', text: 'I recommend ___ because ___' }
];

/** @param {string} title @param {string} section */
export function starters(title, section) {
	if (!title) return general;
	if (/^high value games$/i.test(title))
		return [
			intro,
			{ label: 'playing', text: "Right now I'm playing ___" },
			{ label: 'tier list', text: 'On the game tier list, I’d move ___ because ___' }
		];
	if (/^how to create luck$/i.test(title))
		return [
			intro,
			{ label: 'lucky break', text: 'My luckiest break was ___' },
			{ label: 'make luck', text: 'I grow my luck surface area by ___' }
		];
	const topic = (section || title).replace(/\s+/g, ' ').replaceAll('___', '…').slice(0, 72);
	return [
		intro,
		{ label: 'I’d add', text: `On “${topic}”, I’d add ___` },
		{ label: 'question', text: `On “${topic}”, I’m curious about ___` }
	];
}

export function pageStarters() {
	const heading = document.querySelector('.article-header h1')?.textContent?.trim() || '';
	const current =
		document.querySelector('.floating-toc [aria-current="location"]')?.textContent?.trim() || '';
	return starters(heading, current);
}
