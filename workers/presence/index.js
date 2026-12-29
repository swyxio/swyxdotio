import { OWNER_NICK, normalizeGuestNick } from '../../src/lib/chat-nick.js';
import { validOwnerToken } from './owner.js';
import {
	PRESENCE_COLORS,
	PRESENCE_NICK_INTERVAL_MS,
	PRESENCE_PROTOCOL_VERSION as V,
	PRESENCE_ROOM_LIMIT,
	consumePresenceToken,
	createPresenceRateState,
	normalizePresenceCountry,
	parsePresenceClientFrame,
	presenceAggregateDelta,
	presenceBucketStart,
	presenceFrame
} from '../../src/lib/presence-contracts.js';

const POLICY_VIOLATION = 1008;
const TRY_AGAIN_LATER = 1013;
const REACTION_INTERVAL_MS = 2_000;
const RATE_LIMIT_CLOSE_THRESHOLD = 20;
// One deliberate sitewide coordinator, with a separate per-page room limit.
// At capacity the next connection is rejected rather than showing a false count.
const SITEWIDE_LIMIT = 1_024;
const ADDRESS_LIMIT = 64;
const PERSISTED_PRESENCE_KINDS = new Set([
	'roomFull',
	'malformed',
	'rateLimited',
	'connections',
	'attempts',
	'rateLimitedConnections'
]);
const EXACT_PRESENCE_KINDS = new Set(['connections', 'attempts', 'rateLimitedConnections']);
const UNSENDABLE_CLOSE_CODES = new Set([1004, 1005, 1006]);

function socketAttachment(socket) {
	try {
		return socket.deserializeAttachment();
	} catch {
		return null;
	}
}

function send(socket, frame) {
	try {
		socket.send(presenceFrame(frame));
		return true;
	} catch {
		return false;
	}
}

// Page keys come only from the public registry/manifest at ingress. Unlike
// position frames, a page key can exceed the tiny 128-byte movement limit.
function sendSitewide(socket, frame) {
	try {
		socket.send(JSON.stringify(frame));
		return true;
	} catch {
		return false;
	}
}

function sitewidePageFrame(key, count, title) {
	const base = [V, 'g', key, count];
	const remaining = Array.from(title || '');
	while (remaining.length) {
		const candidate = [...base, remaining.join('')];
		try {
			presenceFrame(candidate);
			return candidate;
		} catch {
			remaining.pop();
		}
	}
	return base;
}

function isConnected(socket) {
	return socket.readyState !== 2 && socket.readyState !== 3;
}

async function roomTag(roomName) {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(roomName));
	return `room:${Array.from(new Uint8Array(digest).slice(0, 16), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

function close(socket, code, reason) {
	try {
		socket.close(code, reason);
	} catch {
		// The peer may already have gone away.
	}
}

function isReplyableCloseCode(code) {
	return (
		Number.isInteger(code) &&
		((code >= 1000 && code <= 1014 && !UNSENDABLE_CLOSE_CODES.has(code)) ||
			(code >= 3000 && code <= 4999))
	);
}

function peerRow(peer) {
	return [peer.id, peer.country, peer.color, peer.x, peer.y, peer.mode, ...(peer.anchor || [])];
}

function makeJoinFrame(peer) {
	return [V, 'j', ...peerRow(peer)];
}

function sitewideReaderFrame(peer) {
	if (peer.owner && peer.ownerUntil > Date.now())
		return [V, 'u', peer.id, peer.pageKey, OWNER_NICK, true];
	return [
		V,
		'u',
		peer.id,
		peer.pageKey,
		normalizeGuestNick(peer.nick) || `reader${peer.id.slice(0, 4)}`
	];
}

export class PresenceRoom {
	constructor(ctx, env) {
		this.ctx = ctx;
		this.env = env;
		// Old per-page objects may still contain untagged hibernating sockets
		// during a rolling deploy. The new sitewide object has no legacy sockets.
		this.legacyPeers = ctx.getWebSockets().filter((socket) => !socketAttachment(socket)?.roomTag);
		this.removedSockets = new WeakSet();
		this.rateStates = new Map();
		this.aggregateBucketStart = presenceBucketStart(Date.now());
		this.aggregateCounts = { connections: 0, malformed: 0, rateLimited: 0, roomFull: 0 };
	}

	get peers() {
		return this.ctx.getWebSockets().filter(isConnected);
	}

	roomPeers(tag) {
		// Untagged legacy sockets only exist in the original per-page object; keep
		// them talking to newly tagged sockets until the main Worker is updated.
		return tag
			? [...this.ctx.getWebSockets(tag), ...this.legacyPeers].filter(isConnected)
			: this.peers;
	}

	sitewideCounts(except = null) {
		const counts = new Map();
		for (const socket of this.peers) {
			if (socket === except) continue;
			const peer = socketAttachment(socket);
			if (!peer?.pageKey) continue;
			const row = counts.get(peer.pageKey) ?? { count: 0, title: peer.pageTitle || '' };
			row.count += 1;
			if (!row.title && peer.pageTitle) row.title = peer.pageTitle;
			counts.set(peer.pageKey, row);
		}
		return counts;
	}

	broadcastSitewide(pageKey, row, except = null) {
		const frame = sitewidePageFrame(pageKey, row.count, row.title);
		for (const socket of this.peers) {
			if (socket !== except && socketAttachment(socket)?.pageKey) sendSitewide(socket, frame);
		}
	}

	broadcastReader(frame, except = null) {
		for (const socket of this.peers) {
			if (socket !== except && socketAttachment(socket)?.pageKey) sendSitewide(socket, frame);
		}
	}

	report(kind) {
		const bucketStart = presenceBucketStart(Date.now());
		if (bucketStart !== this.aggregateBucketStart) {
			this.aggregateBucketStart = bucketStart;
			this.aggregateCounts = { connections: 0, malformed: 0, rateLimited: 0, roomFull: 0 };
		}
		const count = (this.aggregateCounts[kind] ?? 0) + 1;
		this.aggregateCounts[kind] = count;
		const persistedDelta = EXACT_PRESENCE_KINDS.has(kind) ? 1 : presenceAggregateDelta(count);
		// Emit sparse aggregate-only diagnostics. Never include room, peer, country,
		// position, reaction, URL, user agent, or network identifiers.
		if (presenceAggregateDelta(count) > 0) console.warn('presence.aggregate', { kind, count });
		if (persistedDelta > 0 && PERSISTED_PRESENCE_KINDS.has(kind) && this.env?.READ_COUNTERS) {
			this.ctx.waitUntil(
				incrementPresenceCounter(this.env.READ_COUNTERS, kind, persistedDelta, bucketStart).catch(
					() => console.error('presence.counter_failed', { kind })
				)
			);
		}
	}

	// Keep the roster sitewide, but only send positions to other opt-ins on this page.
	broadcastCursor(frame, except, cursorTag) {
		if (!cursorTag) return;
		for (const socket of this.ctx.getWebSockets(cursorTag)) {
			if (socket !== except && isConnected(socket)) send(socket, frame);
		}
	}

	newId() {
		const existing = new Set(
			this.peers.map((socket) => socketAttachment(socket)?.id).filter(Boolean)
		);
		let id;
		do {
			id = crypto.randomUUID().replaceAll('-', '').slice(0, 8);
		} while (existing.has(id));
		return id;
	}

	async fetch(request) {
		const url = new URL(request.url);
		// Only the sibling ChatRoom can call these internal endpoints. Never
		// accept a client-supplied URL, page key, sender id or unmoderated text.
		if (request.method === 'POST' && url.pathname === '/chat-notification') {
			const id = await request.text();
			if (!/^[a-f0-9-]{36}$/.test(id)) return new Response('Invalid message', { status: 400 });
			this.broadcastReader([V, 'z', id]);
			return new Response(null, { status: 204 });
		}
		if (request.method === 'POST' && url.pathname === '/chat-preview') {
			const data = await request.json().catch(() => null);
			if (!data || typeof data.id !== 'string' || !/^[a-f0-9-]{36}$/.test(data.id))
				return new Response('Invalid message', { status: 400 });
			if (data.deleted === true) {
				for (const socket of this.ctx.getWebSockets('social')) send(socket, [V, 'x', data.id]);
				return new Response(null, { status: 204 });
			}
			if (
				typeof data.nick !== 'string' ||
				data.nick.length > 24 ||
				typeof data.text !== 'string' ||
				data.text.length > 200
			)
				return new Response('Invalid excerpt', { status: 400 });
			// Only a live socket knows its own ephemeral capability. Look up the
			// validated room at delivery time, without storing a page in chat.
			const source =
				typeof data.key === 'string' && /^[a-f0-9-]{36}$/.test(data.key)
					? this.ctx.getWebSockets('invite:' + data.key).find(isConnected)
					: null;
			const tag = source && socketAttachment(source)?.roomTag;
			const recipients = new Set(tag ? this.roomPeers(tag) : []);
			const preview = [V, 'v', data.id, data.nick, data.text];
			for (const socket of this.peers) {
				if (socket === source) continue;
				if (recipients.has(socket) && socketAttachment(socket)?.social)
					sendSitewide(socket, preview);
				else send(socket, [V, 'z', data.id]);
			}
			return new Response(null, { status: 204 });
		}
		if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
			return new Response('WebSocket upgrade required', { status: 426 });
		}

		// This internal URL is constructed only after the main Worker validates a
		// key against the public registry or non-private article manifest.
		const roomName = url.searchParams.get('room');
		if (!roomName || !/^(?:page|article):[a-z0-9][a-z0-9_-]*$/.test(roomName)) {
			return new Response('Unknown public page', { status: 400 });
		}
		const pageKey = roomName;
		const pageTitle = Array.from(url.searchParams.get('title') || '')
			.slice(0, 120)
			.join('');
		// New ingress provides daily keyed digests, never a raw address. Missing
		// keys are accepted only for the old per-page ingress during rollout.
		const rateKey = request.headers.get('x-swyx-presence-rate-key');
		const previousRateKey = request.headers.get('x-swyx-presence-previous-key');
		if (
			(rateKey || previousRateKey) &&
			(!rateKey ||
				!previousRateKey ||
				!/^[a-f0-9]{64}$/.test(rateKey) ||
				!/^[a-f0-9]{64}$/.test(previousRateKey))
		) {
			return new Response('Invalid connection key', { status: 400 });
		}
		const tag = await roomTag(roomName);
		const pagePeers = this.roomPeers(tag);
		const addressPeers = new Set();
		if (rateKey && previousRateKey) {
			for (const addressTag of [`address:${rateKey}`, `address:${previousRateKey}`]) {
				for (const socket of this.ctx.getWebSockets(addressTag).filter(isConnected)) {
					addressPeers.add(socket);
				}
			}
		}
		this.report('attempts');
		if (
			pagePeers.length >= PRESENCE_ROOM_LIMIT ||
			this.peers.length >= SITEWIDE_LIMIT ||
			addressPeers.size >= ADDRESS_LIMIT
		) {
			this.report('roomFull');
			const pair = new WebSocketPair();
			const [client, server] = Object.values(pair);
			server.accept();
			close(server, TRY_AGAIN_LATER, 'Room full');
			return new Response(null, { status: 101, webSocket: client });
		}

		const pair = new WebSocketPair();
		const [client, server] = Object.values(pair);
		const id = this.newId();
		// Keep the latest validated public title on all sockets for this page. A
		// new reader with no title inherits it; after the updating reader leaves,
		// surviving hibernated sockets still advertise the most recent title.
		const previousTitle = pagePeers
			.map(socketAttachment)
			.find((peer) => peer?.pageTitle)?.pageTitle;
		const currentTitle = pageTitle || previousTitle || '';
		if (currentTitle) {
			for (const socket of pagePeers) {
				const existing = socketAttachment(socket);
				if (!existing || existing.pageTitle === currentTitle) continue;
				existing.pageTitle = currentTitle;
				try {
					socket.serializeAttachment(existing);
				} catch {
					// A socket that closed during the join need not be updated.
				}
			}
		}
		const cursorTag = `cursors:${tag}`;
		const share = url.searchParams.get('share') === '1';
		const view = url.searchParams.get('view') === '1';
		const peer = {
			id,
			cursorTag: share ? cursorTag : null,
			pageKey,
			nick: `reader${id.slice(0, 4)}`,
			pageTitle: currentTitle,
			roomTag: tag,
			country: normalizePresenceCountry(request.headers.get('x-swyx-presence-country')),
			color: PRESENCE_COLORS[pagePeers.length % PRESENCE_COLORS.length],
			x: 0.5,
			y: 0.5,
			mode: 'd'
		};

		const tags = [tag];
		const inviteKey = url.searchParams.get('social') === '1' ? crypto.randomUUID() : '';
		if (inviteKey) {
			peer.social = true;
			tags.push('social', 'invite:' + inviteKey);
		}
		if (rateKey) tags.push(`address:${rateKey}`);
		if (view) tags.push(cursorTag);
		this.ctx.acceptWebSocket(server, tags);
		server.serializeAttachment(peer);
		this.rateStates.set(id, createPresenceRateState());
		this.report('connections');

		// Snapshot rows are chunked one-per-frame so the protocol's strict 128-byte
		// frame ceiling still holds for a full 32-reader room.
		send(server, [V, 'w', peer.id, [peerRow(peer)]]);
		if (view) {
			for (const socket of pagePeers) {
				const existingPeer = socketAttachment(socket);
				if (existingPeer?.cursorTag === cursorTag) send(server, [V, 's', [peerRow(existingPeer)]]);
			}
		}
		if (share) this.broadcastCursor(makeJoinFrame(peer), server, cursorTag);
		const counts = this.sitewideCounts();
		for (const [key, row] of counts)
			sendSitewide(server, sitewidePageFrame(key, row.count, row.title));
		for (const socket of this.peers) {
			if (socket === server) continue;
			const other = socketAttachment(socket);
			if (other?.pageKey) sendSitewide(server, sitewideReaderFrame(other));
			if (inviteKey && other?.officeUntil > Date.now() && other.ownerUntil > Date.now())
				send(server, [V, 'a', other.id, other.officeUntil]);
		}
		if (inviteKey) send(server, [V, 'i', inviteKey]);
		sendSitewide(server, [V, 'g']);
		this.broadcastSitewide(pageKey, counts.get(pageKey) ?? { count: 0, title: '' }, server);
		this.broadcastReader(sitewideReaderFrame(peer), server);

		return new Response(null, { status: 101, webSocket: client });
	}

	webSocketMessage(socket, raw) {
		const peer = socketAttachment(socket);
		if (!peer) {
			this.report('malformed');
			close(socket, POLICY_VIOLATION, 'Missing socket state');
			return;
		}

		const state = this.rateStates.get(peer.id) ?? createPresenceRateState();
		this.rateStates.set(peer.id, state);
		if (!consumePresenceToken(state)) {
			this.report('rateLimited');
			// Attachment survives hibernation; count each affected connection once.
			if (!peer.rateLimitedReported) {
				peer.rateLimitedReported = true;
				socket.serializeAttachment(peer);
				this.report('rateLimitedConnections');
			}
			if (state.violations >= RATE_LIMIT_CLOSE_THRESHOLD) {
				close(socket, POLICY_VIOLATION, 'Rate limit exceeded');
			}
			return;
		}

		const message = parsePresenceClientFrame(raw);
		if (!message) {
			this.report('malformed');
			close(socket, POLICY_VIOLATION, 'Malformed frame');
			return;
		}

		if (message.type === 'hello') {
			const now = Date.now();
			if (!peer.social || message.target === peer.id || now - (peer.helloAt || 0) < 10_000) return;
			const target = this.roomPeers(peer.roomTag).find((other) => {
				const recipient = socketAttachment(other);
				return other !== socket && recipient?.social && recipient.id === message.target;
			});
			if (!target) return;
			peer.helloAt = now;
			socket.serializeAttachment(peer);
			send(target, [V, 'h', peer.id]);
			return;
		}

		if (message.type === 'office') {
			const now = Date.now();
			if (!peer.social || !peer.owner || !(peer.ownerUntil > now)) return;
			if (message.open && (peer.officeUntil > now || now - (peer.officeAt || 0) < 60_000)) return;
			if (message.until && message.until <= now) return;
			if (message.open) peer.officeAt = now;
			peer.officeUntil = message.open
				? Math.min(now + 30 * 60_000, peer.ownerUntil, message.until ?? Infinity)
				: 0;
			socket.serializeAttachment(peer);
			if (peer.officeUntil) this.ctx.waitUntil(this.scheduleExpiry(peer.officeUntil));
			this.announceOffice(peer);
			return;
		}

		if (message.type === 'position') {
			if (!peer.cursorTag) return;
			peer.x = message.x;
			peer.y = message.y;
			peer.mode = message.mode;
			if (message.anchor) peer.anchor = message.anchor;
			else delete peer.anchor;
			socket.serializeAttachment(peer);
			this.broadcastCursor(
				[V, 'm', peer.id, peer.x, peer.y, peer.mode, ...(peer.anchor || [])],
				socket,
				peer.cursorTag
			);
			return;
		}

		if (message.type === 'nick' || message.type === 'owner') {
			const owner = message.type === 'owner';
			if (owner && !validOwnerToken(this.env, message.token)) return;
			const nick = owner ? OWNER_NICK : message.nick;
			const ownerUntil = owner ? Number(message.token.split('.')[0]) : 0;
			if (peer.nick === nick && (peer.ownerUntil || 0) === ownerUntil) return;
			const now = Date.now();
			if (now - state.nickAt < PRESENCE_NICK_INTERVAL_MS) return;
			state.nickAt = now;
			peer.nick = nick;
			peer.owner = owner;
			peer.ownerUntil = ownerUntil;
			if (peer.officeUntil && !owner) {
				peer.officeUntil = 0;
				this.announceOffice(peer);
			}
			if (owner) this.ctx.waitUntil(this.scheduleExpiry(ownerUntil));
			socket.serializeAttachment(peer);
			if (peer.pageKey) this.broadcastReader(sitewideReaderFrame(peer), socket);
			// The host needs confirmation before exposing the owner controls.
			if (peer.social && owner) sendSitewide(socket, sitewideReaderFrame(peer));
			return;
		}

		if (message.type === 'reaction') {
			const now = Date.now();
			if (now - state.reactionAt < REACTION_INTERVAL_MS) return;
			state.reactionAt = now;
			// A deliberate wave is page scoped and carries no position.
			for (const recipient of this.roomPeers(peer.roomTag)) {
				send(recipient, [V, 'r', peer.id, message.reaction]);
			}
			return;
		}

		if (message.type === 'share' && !state.shared) {
			state.shared = true;
			this.broadcastCursor([V, 'c', peer.id], socket, peer.cursorTag);
		}
	}

	announceOffice(peer) {
		for (const socket of this.ctx.getWebSockets('social'))
			send(socket, [V, 'a', peer.id, peer.officeUntil]);
	}

	async scheduleExpiry(expiry) {
		const current = await this.ctx.storage.getAlarm();
		if (current === null || current > expiry) await this.ctx.storage.setAlarm(expiry);
	}

	async alarm() {
		let next = Infinity;
		for (const socket of this.peers) {
			const peer = socketAttachment(socket);
			if (!peer?.owner) continue;
			if (peer.officeUntil && peer.officeUntil <= Date.now()) {
				peer.officeUntil = 0;
				socket.serializeAttachment(peer);
				this.announceOffice(peer);
			}
			if (peer.officeUntil) next = Math.min(next, peer.officeUntil);
			if (peer.ownerUntil > Date.now()) {
				next = Math.min(next, peer.ownerUntil);
				continue;
			}
			peer.owner = false;
			peer.ownerUntil = 0;
			peer.nick = `reader${peer.id.slice(0, 4)}`;
			socket.serializeAttachment(peer);
			this.broadcastReader(sitewideReaderFrame(peer), socket);
		}
		if (Number.isFinite(next)) await this.ctx.storage.setAlarm(next);
	}

	webSocketClose(socket, code) {
		// Explicitly reciprocate valid peer Close frames. The runtime compatibility
		// flag should do this automatically, but older hibernated objects have been
		// observed leaving clients at 1006 without this reply.
		if (isReplyableCloseCode(code)) close(socket, code, '');
		this.remove(socket);
	}

	webSocketError(socket) {
		this.remove(socket);
	}

	remove(socket) {
		const peer = socketAttachment(socket);
		if (!peer || this.removedSockets.has(socket)) return;
		this.removedSockets.add(socket);
		this.legacyPeers = this.legacyPeers.filter((legacy) => legacy !== socket);
		this.rateStates.delete(peer.id);
		this.broadcastCursor([V, 'l', peer.id], socket, peer.cursorTag);
		if (peer.pageKey) {
			this.broadcastReader([V, 'q', peer.id], socket);
			const row = this.sitewideCounts(socket).get(peer.pageKey) ?? { count: 0, title: '' };
			this.broadcastSitewide(peer.pageKey, row, socket);
		}
	}
}

export default {
	fetch() {
		return new Response('Not found', { status: 404 });
	}
};

/** @param {D1Database} database @param {string} kind @param {number} delta @param {number} bucketStart */
async function incrementPresenceCounter(database, kind, delta, bucketStart) {
	await database
		.prepare(
			`INSERT INTO presence_monitor_hourly (bucket_start, kind, count)
			 VALUES (?1, ?2, ?3)
			 ON CONFLICT(bucket_start, kind) DO UPDATE SET count = count + excluded.count`
		)
		.bind(bucketStart, kind, delta)
		.run();
}

export { ChatRoom } from './chat-room.js';
