import { validOwnerToken, issueOwnerToken } from './owner.js';
import {
	CHAT_NICK_LIMIT,
	OWNER_NICK,
	normalizeGuestNick,
	isReservedChatNick
} from '../../src/lib/chat-nick.js';

// Only the server can grant the owner alias. Guest nicknames are unverified.
export const CHAT_RETENTION_MS = 48 * 60 * 60 * 1000;
export const CHAT_HISTORY_LIMIT = 150;
export const CHAT_FRAME_LIMIT = 4096;
export const CHAT_MESSAGE_LIMIT = 500;
const MESSAGE_INTERVAL_MS = 3000;
const ROOM_LIMIT = 256;
const TEXT_CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const REQUEST_ID = /^[a-zA-Z0-9_-]{1,64}$/;

/** @param {unknown} raw */
export function parseChatMessage(raw) {
	if (
		typeof raw !== 'string' ||
		raw.length > CHAT_FRAME_LIMIT ||
		new TextEncoder().encode(raw).byteLength > CHAT_FRAME_LIMIT
	)
		return null;
	try {
		const frame = JSON.parse(raw);
		if (!frame || !['message', 'identify'].includes(frame.type)) return null;
		const { requestId, ownerToken, ownerHandle } = frame;
		if (typeof requestId !== 'string' || !REQUEST_ID.test(requestId)) return null;
		const invalid = {
			error: 'Please use a name and a message within the character limits.',
			requestId
		};
		const identify = frame.type === 'identify';
		if (!identify && typeof frame.text !== 'string') return null;
		const text = identify ? null : frame.text.trim();
		if (!identify && (!text || text.length > CHAT_MESSAGE_LIMIT || TEXT_CONTROL.test(text)))
			return invalid;
		if (!identify && typeof ownerToken === 'string') return { requestId, ownerToken, text };
		if (
			typeof ownerHandle === 'string' &&
			ownerHandle.length &&
			ownerHandle.length <= CHAT_NICK_LIMIT
		)
			return { requestId, ownerHandle, text };
		if (identify || ownerHandle !== undefined || typeof frame.nick !== 'string') return invalid;
		const nick = normalizeGuestNick(frame.nick);
		if (!nick && frame.nick.length <= CHAT_NICK_LIMIT && isReservedChatNick(frame.nick))
			return { requestId, ownerHandle: frame.nick, text };
		return nick ? { requestId, nick, text } : invalid;
	} catch {
		return null;
	}
}

function send(socket, frame) {
	try {
		socket.send(JSON.stringify(frame));
	} catch {
		// The browser may have disconnected before the reply was ready.
	}
}

export class ChatRoom {
	constructor(ctx, env) {
		this.ctx = ctx;
		this.env = env;
		// Pending handlers keep the object awake, so this transient lock resets
		// safely if the object is restarted after a failed operation.
		this.pendingSockets = new WeakSet();
		this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS chat_messages (
			id TEXT PRIMARY KEY,
			nick TEXT NOT NULL,
			text TEXT NOT NULL,
			created_at INTEGER NOT NULL,
			is_owner INTEGER NOT NULL DEFAULT 0
		)`);
		// Old rows are always guests, even if someone previously used the exact alias.
		const columns = this.ctx.storage.sql.exec('PRAGMA table_info(chat_messages)').toArray();
		if (!columns.some((column) => column.name === 'is_owner')) {
			this.ctx.storage.sql.exec(
				'ALTER TABLE chat_messages ADD COLUMN is_owner INTEGER NOT NULL DEFAULT 0'
			);
		}
		this.ctx.storage.sql.exec(
			'CREATE INDEX IF NOT EXISTS chat_messages_created_at ON chat_messages(created_at)'
		);
	}

	recentMessages() {
		// Filter and delete stale rows even if Cloudflare delayed an alarm.
		this.deleteExpired(Date.now());
		return this.ctx.storage.sql
			.exec(
				'SELECT id, nick, text, created_at AS createdAt, is_owner FROM chat_messages ORDER BY created_at DESC, id DESC LIMIT ?',
				CHAT_HISTORY_LIMIT
			)
			.toArray()
			.reverse()
			.map(({ is_owner, ...row }) => ({
				...row,
				nick: is_owner ? OWNER_NICK : normalizeGuestNick(row.nick) || 'guest',
				owner: is_owner === 1
			}));
	}

	async fetch(request) {
		if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
			return new Response('WebSocket upgrade required', { status: 426 });
		}
		const rateKey = request.headers.get('x-chat-rate-key');
		if (!rateKey || !/^[a-f0-9]{64}$/.test(rateKey) || !this.env.CHAT_MESSAGE_RATE_LIMITER) {
			return new Response('Chat unavailable', { status: 503 });
		}
		if (this.ctx.getWebSockets().length >= ROOM_LIMIT) {
			return new Response('Chat room is full', { status: 503 });
		}

		const rows = this.recentMessages();
		const pair = new WebSocketPair();
		const [client, server] = Object.values(pair);
		this.ctx.acceptWebSocket(server);
		server.serializeAttachment({ lastMessageAt: 0, rateKey });
		send(server, { type: 'history', messages: rows });
		return new Response(null, { status: 101, webSocket: client });
	}

	async webSocketMessage(socket, raw) {
		const now = Date.now();
		const attachment = socket.deserializeAttachment() || { lastMessageAt: 0 };
		// This bounds all frames, including malformed ones, before parsing them.
		if (!attachment.frameWindowAt || now - attachment.frameWindowAt >= 1000) {
			attachment.frameWindowAt = now;
			attachment.framesInWindow = 0;
		}
		attachment.framesInWindow = (attachment.framesInWindow || 0) + 1;
		socket.serializeAttachment(attachment);
		if (attachment.framesInWindow > 10) {
			try {
				socket.close(1008, 'Rate limit exceeded');
			} catch {
				// It may already be closed.
			}
			return;
		}
		const input = parseChatMessage(raw);
		if (!input) {
			send(socket, { type: 'error', message: 'Invalid chat message.' });
			return;
		}
		if ('error' in input) {
			send(socket, { type: 'error', requestId: input.requestId, message: input.error });
			return;
		}
		if (this.pendingSockets.has(socket) || now - attachment.lastMessageAt < MESSAGE_INTERVAL_MS) {
			send(socket, {
				type: 'error',
				requestId: input.requestId,
				message: 'Please wait a moment before sending again.'
			});
			return;
		}
		this.pendingSockets.add(socket);

		try {
			if (!attachment.rateKey || !this.env.CHAT_MESSAGE_RATE_LIMITER) throw new Error();
			if (!(await this.env.CHAT_MESSAGE_RATE_LIMITER.limit({ key: attachment.rateKey })).success) {
				send(socket, {
					type: 'error',
					requestId: input.requestId,
					message: 'Please wait before sending more messages.'
				});
				return;
			}
			// Count failed owner attempts against the same per-address limit as sends.
			const token = 'ownerHandle' in input ? issueOwnerToken(this.env, input.ownerHandle) : null;
			const owner = Boolean(token) || validOwnerToken(this.env, input.ownerToken);
			if (!input.nick && !owner) {
				send(socket, {
					type: 'error',
					requestId: input.requestId,
					code: 'reserved_nick',
					message: 'That nickname is reserved. Please choose another.'
				});
				return;
			}
			if (input.text === null) {
				send(socket, { type: 'ack', requestId: input.requestId, ownerToken: token });
				return;
			}
			// Schedule first: if an invocation ends between these operations, an
			// empty alarm is harmless; an unscheduled persisted message is not.
			const due = now + CHAT_RETENTION_MS;
			const existing = await this.ctx.storage.getAlarm();
			if (existing === null || existing > due) await this.ctx.storage.setAlarm(due);
			const message = {
				id: crypto.randomUUID(),
				nick: owner ? OWNER_NICK : input.nick,
				owner,
				text: input.text,
				createdAt: Date.now()
			};
			this.ctx.storage.sql.exec(
				'INSERT INTO chat_messages (id, nick, text, created_at, is_owner) VALUES (?, ?, ?, ?, ?)',
				message.id,
				message.nick,
				message.text,
				message.createdAt,
				Number(owner)
			);
			// Only successful sends start the cooldown. Re-read the attachment to
			// preserve frame-limit updates from any overlapping rejected send.
			try {
				const latest = socket.deserializeAttachment() || attachment;
				latest.lastMessageAt = message.createdAt;
				socket.serializeAttachment(latest);
			} catch {
				// A disconnected sender may no longer have an attachment.
			}
			for (const peer of this.ctx.getWebSockets()) send(peer, { type: 'message', message });
			// Presence already connects eligible public-page readers. Reuse it for a
			// best-effort unread signal instead of opening a second socket per tab.
			if (this.env.PRESENCE_ROOMS) {
				try {
					this.ctx.waitUntil(
						Promise.resolve()
							.then(() => {
								const rooms = this.env.PRESENCE_ROOMS;
								return rooms.get(rooms.idFromName('sitewide')).fetch(
									new Request('https://presence.internal/chat-notification', {
										method: 'POST',
										body: message.id
									})
								);
							})
							.catch(() => {})
					);
				} catch {
					// An unavailable notification must not undo a stored chat message.
				}
			}
			send(socket, {
				type: 'ack',
				requestId: input.requestId,
				id: message.id,
				...(token && { ownerToken: token })
			});
		} catch {
			// Never log public message contents or network identifiers.
			send(socket, {
				type: 'error',
				requestId: input.requestId,
				message: 'Message could not be sent. Please try again.'
			});
		} finally {
			this.pendingSockets.delete(socket);
		}
	}

	deleteExpired(now) {
		this.ctx.storage.sql.exec(
			'DELETE FROM chat_messages WHERE created_at <= ?',
			now - CHAT_RETENTION_MS
		);
	}

	async alarm() {
		this.deleteExpired(Date.now());
		const oldest = this.ctx.storage.sql
			.exec('SELECT MIN(created_at) AS createdAt FROM chat_messages')
			.one().createdAt;
		if (oldest !== null) await this.ctx.storage.setAlarm(oldest + CHAT_RETENTION_MS);
	}

	webSocketClose(socket, code) {
		if (
			(code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code)) ||
			(code >= 3000 && code <= 4999)
		) {
			try {
				socket.close(code, '');
			} catch {
				// It may already be closed.
			}
		}
	}

	webSocketError() {
		// The runtime discards failed sockets; there is no user state to retain.
	}
}
