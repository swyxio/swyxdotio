// Validate the built-in prompts without treating separators in ordinary messages as blanks.
/** @param {string} text */
export function hasPromptBlank(text) {
	return (
		text.includes('___') &&
		/^(?:hey everyone, i'm from |a\/s\/l\? mine is |this is whack\. |I'm reading |I recommend |Right now I'm playing |On the game tier list, |My luckiest break was |I grow my luck surface area by |On “.{1,72}”, I(?:’d add|’m curious about) )/iu.test(
			text.trim()
		)
	);
}

/** @param {string} nick */
export function mutedNickKey(nick) {
	// Fold compatibility forms and case variants such as sharp s and final sigma.
	return nick
		.normalize('NFKC')
		.replace(/\p{Default_Ignorable_Code_Point}/gu, '')
		.toLowerCase()
		.replaceAll('ß', 'ss')
		.replaceAll('ς', 'σ')
		.normalize('NFKC');
}

export const CHAT_NICK_LIMIT = 24;
export const OWNER_NICK = 'swyx';
// eslint-disable-next-line no-control-regex
const NICK_CONTROL = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;

/** @param {unknown} value */
export function normalizeGuestNick(value) {
	if (typeof value !== 'string') return null;
	const nick = value.trim();
	return nick &&
		nick.length <= CHAT_NICK_LIMIT &&
		!NICK_CONTROL.test(nick) &&
		!isReservedChatNick(nick)
		? nick
		: null;
}

// Compare only the skeleton. Keep ordinary readers' spelling and script intact.
/** @param {string} nick */
export function isReservedChatNick(nick) {
	const folded = nick
		.normalize('NFKD')
		.toLowerCase()
		.replace(/\p{Default_Ignorable_Code_Point}/gu, '')
		.replace(/[ѕꜱꮪ🇸]/gu, 's')
		.replace(/[ωшщѡԝաᴡᗯ🇼]/gu, 'w')
		.replace(/[уүγყʏ🇾]/gu, 'y')
		.replace(/[хχꭓ🇽]/gu, 'x');
	const pattern = /s+(?:w|vv|uu)+y+x/u;
	// Symbols and digits can be either separators or stand-ins for letters.
	if (pattern.test(folded.replace(/\P{L}/gu, ''))) return true;
	const substitutions = folded
		.replace(/[$5💲]/gu, 's')
		.replaceAll('\\/\\/', 'w')
		.replaceAll('¥', 'y')
		.replace(/[×✕✖❌❎]/gu, 'x');
	return pattern.test(substitutions.replace(/\P{L}/gu, ''));
}
