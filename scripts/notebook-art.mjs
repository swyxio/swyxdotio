// Run with libwebp installed after replacing an original. The small mobile
// thumbnails avoid downloading full-size desktop illustrations for every row.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { FEATURED_ESSAYS, thumbnail } from '../src/lib/featured-essays.js';

function resize(source, output, width, quality) {
	execFileSync('cwebp', [
		'-quiet',
		'-m',
		'6',
		'-resize',
		String(width),
		'0',
		'-alpha_q',
		'65',
		'-q',
		String(quality),
		'static' + source,
		'-o',
		'static' + output
	]);
}

mkdirSync('static/assets/literary/thumbs', { recursive: true });
for (const { illustration } of FEATURED_ESSAYS) {
	resize(illustration, thumbnail(illustration), 88, 60);
}
resize('/assets/personal/two-cities.webp', '/assets/personal/two-cities-small.webp', 640, 74);
resize('/assets/personal/two-cities.webp', '/assets/personal/two-cities-postcard.webp', 960, 76);
resize(
	'/assets/literary/messenger-bird.webp',
	'/assets/literary/thumbs/messenger-bird.webp',
	248,
	67
);
