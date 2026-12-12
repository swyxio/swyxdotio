import { createHmac, timingSafeEqual } from 'node:crypto';

const SESSION_MS = 12 * 60 * 60 * 1000;

// A tab can authenticate both sockets without sending the handle to presence.
// Bind proofs to the current handle so rotating either secret revokes them.
function signature(env, expiry) {
	return createHmac('sha256', env.CHAT_OWNER_SIGNING_KEY)
		.update(`chat-owner:${expiry}:${env.CHAT_OWNER_HANDLE}`)
		.digest('hex');
}

export function issueOwnerToken(env, handle) {
	if (!env.CHAT_OWNER_HANDLE || !env.CHAT_OWNER_SIGNING_KEY || handle !== env.CHAT_OWNER_HANDLE)
		return null;
	const expiry = Date.now() + SESSION_MS;
	return `${expiry}.${signature(env, expiry)}`;
}

export function validOwnerToken(env, token) {
	if (
		!env.CHAT_OWNER_HANDLE ||
		!env.CHAT_OWNER_SIGNING_KEY ||
		typeof token !== 'string' ||
		!/^\d{13}\.[a-f0-9]{64}$/.test(token)
	)
		return false;
	const [expiry, mac] = token.split('.');
	return (
		Number(expiry) > Date.now() &&
		timingSafeEqual(new TextEncoder().encode(mac), new TextEncoder().encode(signature(env, expiry)))
	);
}
