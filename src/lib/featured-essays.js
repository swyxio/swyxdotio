/** The small, opinionated bookshelf above the complete writing archive. */
export const FEATURED_ESSAYS = [
	{
		href: '/learn-in-public',
		illustration: '/assets/literary/learning-vignette.webp',
		quote: 'By teaching you, they teach many.',
		note: 'Who else learns when you ask?',
		title: 'Learn in Public',
		description: 'The most effective way to learn, build a reputation, and find your people.',
		category: 'A useful philosophy'
	},
	{
		href: '/create-luck',
		illustration: '/assets/literary/luck-vignette.webp',
		quote: 'luck can be created',
		note: 'How much of luck is a skill?',
		title: 'How to Create Luck',
		description: 'Luck is random. Creating more chances for it is a skill.',
		category: 'Careers & curiosity'
	},
	{
		href: 'https://www.latent.space/p/ai-engineer',
		illustration: '/assets/literary/engineer-vignette.webp',
		quote: 'API docs and a spare afternoon',
		note: 'What changed in ten years?',
		title: 'The Rise of the AI Engineer',
		description: 'A new discipline emerges between research and the rest of the world.',
		category: 'Dispatches from the future'
	},
	{
		href: '/cognition',
		illustration: '/assets/literary/cognition-vignette.webp',
		quote: 'the idea maze of joining Cognition',
		note: 'Follow the five turns.',
		title: 'Cognition: The Devin is in the Details',
		description: 'A closer look at agent labs, software agents, and the people building them.',
		category: 'Artificial intelligence'
	},
	{
		href: '/js-third-age',
		illustration: '/assets/literary/javascript-vignette.webp',
		quote: "What will the end of JavaScript's Third Age around ~2030 look like?",
		note: 'Come back to this in 2030.',
		title: 'The Third Age of JavaScript',
		description: 'A field guide to the changing of the guard in JavaScript.',
		category: 'Web histories'
	},
	{
		href: '/api-economy',
		illustration: '/assets/literary/api-economy-vignette.webp',
		quote: 'build full fledged products faster',
		note: 'What does that speed cost?',
		title: 'The Light and Dark Side of the API Economy',
		description: 'What happens when software economics and society meet at an endpoint.',
		category: 'Technology & society'
	},
	{
		href: '/cloudflare-go',
		illustration: '/assets/literary/cloudflare-vignette.webp',
		quote: 'Cloudflare is playing Go',
		note: 'Two games, one board.',
		title: 'Eating the Cloud from Outside In',
		description: 'AWS plays chess. Cloudflare plays Go.',
		category: 'Maps of the internet'
	},
	{
		href: '/part-time-creator-manifesto',
		illustration: '/assets/literary/creator-vignette.webp',
		quote: "I didn't want to quit my job.",
		note: 'What happens after the first $100k?',
		title: 'The Part-Time Creator Manifesto',
		description: 'Have a job, by all means. Just do not be your job.',
		category: 'Careers & curiosity'
	},
	{
		href: '/why-temporal',
		illustration: '/assets/literary/temporal-vignette.webp',
		quote: 'long-running and tie together multiple services',
		note: 'What happens when step two fails?',
		title: 'Temporal: the iPhone of System Design',
		description: 'Why a different mental model for distributed systems matters.',
		category: 'Things worth noticing'
	},
	{
		href: '/sg-guide',
		illustration: '/assets/literary/singapore-vignette.webp',
		quote: 'a simple bridge in Mount Faber',
		note: 'Walk here before breakfast.',
		title: "Swyx's Simple Guide to Singapore",
		description: 'A personal field guide to the place where this story started.',
		category: 'Postcards from home'
	},
	{
		href: '/upload',
		illustration: '/assets/literary/upload-vignette.webp',
		quote: 'the first day of the rest of your life.',
		note: 'Read the first line again at the end.',
		title: 'The Upload',
		description: 'A small excursion into speculative fiction.',
		category: 'After-hours fiction'
	}
];

/** @param {string} illustration */
export function thumbnail(illustration) {
	return illustration.replace('/literary/', '/literary/thumbs/');
}

/** @param {string} slug */
export function featuredEssay(slug) {
	return FEATURED_ESSAYS.find((item) => item.href === '/' + slug);
}
