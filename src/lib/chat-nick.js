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
