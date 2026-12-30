// Reuse the publication already read by the edge hook. Prerendered pages
// don't have a live generation, so they get a shorter local freshness window.
/** @type {import('./$types').LayoutServerLoad} */
export function load({ locals }) {
	return { searchGeneration: locals.searchGeneration ?? '' };
}
