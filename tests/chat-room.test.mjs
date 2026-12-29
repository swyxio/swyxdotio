import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { chatRateKey } from '../src/lib/chat-server.js';
import { isAllowedPresenceRequest } from '../src/lib/presence-server.js';
import { CHAT_RETENTION_MS, ChatRoom, parseChatMessage } from '../workers/presence/chat-room.js';

const TOKEN = 'a'.repeat(64);

function socket(rateKey = TOKEN) {
	let attachment = { lastMessageAt: 0, rateKey };
	return {
		frames: [],
		closed: null,
		deserializeAttachment: () => structuredClone(attachment),
		serializeAttachment(value) {
			attachment = structuredClone(value);
		},
		send(frame) {
			this.frames.push(JSON.parse(frame));
		},
		close(code, reason) {
			this.closed = { code, reason };
		}
	};
}

function roomHarness(limiter = { limit: async () => ({ success: true }) }) {
	const db = new DatabaseSync(':memory:');
	let nextAlarm = null;
	const peers = [];
	const ctx = {
		getWebSockets: () => peers,
		storage: {
			sql: {
				exec(statement, ...params) {
					const prepared = db.prepare(statement);
					if (/^\s*(select|pragma)/i.test(statement)) {
						const rows = prepared.all(...params);
						return { toArray: () => rows, one: () => rows[0] };
					}
					prepared.run(...params);
					return {};
				}
			},
			async getAlarm() {
				return nextAlarm;
			},
			async setAlarm(time) {
				nextAlarm = time;
			}
		}
	};
	return {
		db,
		ctx,
		peers,
		env: { CHAT_MESSAGE_RATE_LIMITER: limiter },
		get nextAlarm() {
			return nextAlarm;
		},
		clearAlarm() {
			nextAlarm = null;
		}
	};
}

function frame(requestId, nick, text) {
	return JSON.stringify({ type: 'message', requestId, nick, text });
}

test('successful chat sends signal presence with only the message ID', async () => {
	const h = roomHarness();
	const sender = socket();
	h.peers.push(sender);
	const tasks = [];
	const requests = [];
	h.ctx.waitUntil = (task) => tasks.push(task);
	h.env.PRESENCE_ROOMS = {
		idFromName: (name) => name,
		get: (name) => ({
			async fetch(request) {
				requests.push({ name, method: request.method, body: await request.text() });
				return new Response(null, { status: 204 });
			}
		})
	};
	const room = new ChatRoom(h.ctx, h.env);
	await room.webSocketMessage(sender, frame('notice', 'alice', 'private-to-chat-content'));
	await Promise.all(tasks);
	assert.equal(requests.length, 1);
	assert.deepEqual(requests[0], {
		name: 'sitewide',
		method: 'POST',
		body: sender.frames[0].message.id
	});
	assert.equal(sender.frames.at(-1).type, 'ack');
});

test('chat accepts bounded plain text and rejects malformed and control characters', () => {
	assert.deepEqual(parseChatMessage(frame('request_1', ' visitor ', ' hello ')), {
		requestId: 'request_1',
		nick: 'visitor',
		text: 'hello'
	});
	assert.equal(parseChatMessage('x'.repeat(4097)), null);
	assert.equal(parseChatMessage(frame('bad id!', 'visitor', 'hello')), null);
	assert.equal(parseChatMessage(new Uint8Array([1])), null);
	assert.ok(parseChatMessage(frame('abc', 'visitor', 'x'.repeat(501))).error);
	assert.ok(parseChatMessage(frame('abc', 'x'.repeat(25), 'hello')).error);
	assert.ok(parseChatMessage(frame('abc', 'visitor', 'hello\u202Eevil')).error);
	assert.equal(parseChatMessage(frame('abc', 'visitor', 'first\nsecond')).text, 'first\nsecond');
});

test('chat ingress uses the existing same-origin socket boundary and a rotating keyed address digest', async () => {
	const headers = { origin: 'https://swyx.io', upgrade: 'websocket', 'user-agent': 'Mozilla/5.0' };
	assert.equal(
		isAllowedPresenceRequest(new Request('https://swyx.io/api/chat', { headers })),
		true
	);
	assert.equal(
		isAllowedPresenceRequest(
			new Request('https://swyx.io/api/chat', {
				headers: { ...headers, origin: 'https://evil.example' }
			})
		),
		false
	);
	const first = await chatRateKey('test secret', '192.0.2.1', '2026-10-20');
	assert.match(first, /^[a-f0-9]{64}$/);
	assert.equal(first, await chatRateKey('test secret', '192.0.2.1', '2026-10-20'));
	assert.notEqual(first, await chatRateKey('test secret', '192.0.2.1', '2026-10-21'));
	assert.notEqual(first, await chatRateKey('different secret', '192.0.2.1', '2026-10-20'));
	assert.ok(!first.includes('192.0.2.1'));
});

test('persists before acknowledging, broadcasts to all peers, and keeps socket limits after hibernation', async () => {
	const realNow = Date.now;
	let now = 1_000_000;
	Date.now = () => now;
	try {
		const h = roomHarness();
		const a = socket();
		const b = socket('b'.repeat(64));
		h.peers.push(a, b);
		let room = new ChatRoom(h.ctx, h.env);
		await room.webSocketMessage(a, frame('first', 'alice', 'hello'));
		const saved = h.db.prepare('SELECT nick, text, created_at FROM chat_messages').all();
		assert.equal(saved.length, 1);
		assert.deepEqual({ ...saved[0] }, { nick: 'alice', text: 'hello', created_at: now });
		assert.equal(h.nextAlarm, now + CHAT_RETENTION_MS);
		assert.equal(a.frames[0].type, 'message');
		assert.deepEqual(b.frames[0], a.frames[0]);
		assert.deepEqual(a.frames[1], { type: 'ack', requestId: 'first', id: a.frames[0].message.id });

		// Reconstruct the object as the runtime does after hibernation.
		room = new ChatRoom(h.ctx, h.env);
		now += 1000;
		await room.webSocketMessage(a, frame('second', 'alice', 'too soon'));
		assert.equal(a.frames.at(-1).type, 'error');
		assert.equal(a.frames.at(-1).requestId, 'second');
		now += 3000;
		await room.webSocketMessage(a, frame('third', 'alice', 'back again'));
		assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM chat_messages').get().n, 2);
		assert.equal(b.frames.at(-1).message.text, 'back again');
	} finally {
		Date.now = realNow;
	}
});

test('alarm deletes expired rows even with no connected clients and schedules remaining rows', async () => {
	const realNow = Date.now;
	let now = 2_000_000;
	Date.now = () => now;
	try {
		const h = roomHarness();
		const room = new ChatRoom(h.ctx, h.env);
		const peer = socket();
		h.peers.push(peer);
		await room.webSocketMessage(peer, frame('a', 'alice', 'old'));
		now += 5000;
		await room.webSocketMessage(peer, frame('b', 'alice', 'new'));
		h.peers.length = 0;
		now = 2_000_000 + CHAT_RETENTION_MS;
		h.clearAlarm(); // Cloudflare clears the alarm as it starts invoking it.
		await room.alarm();
		const rows = h.db.prepare('SELECT text FROM chat_messages').all();
		assert.deepEqual(
			rows.map((row) => row.text),
			['new']
		);
		assert.equal(h.nextAlarm, now + 5000);
		now += 5000;
		h.clearAlarm();
		await room.alarm();
		assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM chat_messages').get().n, 0);
		assert.equal(h.nextAlarm, null);
	} finally {
		Date.now = realNow;
	}
});

test('failed storage or limiter requests do not start the per-socket cooldown', async () => {
	let calls = 0;
	const h = roomHarness({
		async limit() {
			calls += 1;
			return { success: calls !== 1 };
		}
	});
	let failStorage = true;
	const originalGetAlarm = h.ctx.storage.getAlarm;
	h.ctx.storage.getAlarm = async () => {
		if (failStorage) {
			failStorage = false;
			throw new Error('temporary storage error');
		}
		return originalGetAlarm();
	};
	const peer = socket();
	h.peers.push(peer);
	const room = new ChatRoom(h.ctx, h.env);

	await room.webSocketMessage(peer, frame('rate-rejected', 'alice', 'hello'));
	assert.equal(peer.frames.at(-1).requestId, 'rate-rejected');
	assert.equal(peer.frames.at(-1).type, 'error');
	await room.webSocketMessage(peer, frame('storage-failed', 'alice', 'hello'));
	assert.equal(peer.frames.at(-1).requestId, 'storage-failed');
	assert.equal(peer.frames.at(-1).type, 'error');
	assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM chat_messages').get().n, 0);
	await room.webSocketMessage(peer, frame('retry', 'alice', 'hello'));
	assert.equal(peer.frames.at(-1).requestId, 'retry');
	assert.equal(peer.frames.at(-1).type, 'ack');
	assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM chat_messages').get().n, 1);
});

test('a second send cannot overlap a pending send on the same socket', async () => {
	let resolveLimit;
	const limitResult = new Promise((resolve) => (resolveLimit = resolve));
	const h = roomHarness({ limit: () => limitResult });
	const peer = socket();
	h.peers.push(peer);
	const room = new ChatRoom(h.ctx, h.env);
	const first = room.webSocketMessage(peer, frame('first', 'alice', 'one'));
	await room.webSocketMessage(peer, frame('overlap', 'alice', 'two'));
	assert.equal(peer.frames.at(-1).requestId, 'overlap');
	assert.equal(peer.frames.at(-1).type, 'error');
	assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM chat_messages').get().n, 0);
	resolveLimit({ success: true });
	await first;
	assert.equal(peer.frames.at(-1).requestId, 'first');
	assert.equal(peer.frames.at(-1).type, 'ack');
	await room.webSocketMessage(peer, frame('too-soon', 'alice', 'three'));
	assert.equal(peer.frames.at(-1).requestId, 'too-soon');
	assert.equal(peer.frames.at(-1).type, 'error');
	assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM chat_messages').get().n, 1);
});

test('shared-key message limits survive reconnecting; malformed frame floods close the socket', async () => {
	let count = 0;
	const seenKeys = [];
	const h = roomHarness({
		async limit({ key }) {
			seenKeys.push(key);
			count += 1;
			return { success: count === 1 };
		}
	});
	const room = new ChatRoom(h.ctx, h.env);
	const first = socket();
	const second = socket();
	h.peers.push(first, second);
	await room.webSocketMessage(first, frame('first', 'alice', 'one'));
	await room.webSocketMessage(second, frame('next', 'alice', 'two'));
	assert.equal(second.frames.at(-1).type, 'error');
	assert.deepEqual(seenKeys, [TOKEN, TOKEN]);
	assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM chat_messages').get().n, 1);
	const spammer = socket();
	for (let i = 0; i < 11; i++) await room.webSocketMessage(spammer, 'bad');
	assert.equal(spammer.closed.code, 1008);
});

test('reserved names are rejected even on direct sockets, without a configured secret or a cooldown', async () => {
	const h = roomHarness();
	const sender = socket();
	const reader = socket();
	h.peers.push(sender, reader);
	const room = new ChatRoom(h.ctx, h.env);
	for (const nick of [
		'swyx',
		'real_SWyX99',
		's.w-y_x',
		'Śẃŷẍ',
		'ｓｗｙｘ',
		'ѕԝух',
		's\u200bw y x',
		'sㅤw5yx',
		'$w¥×',
		'🇸🇼🇾🇽',
		's\\/\\/yx',
		'5wyyx',
		'svvyx'
	]) {
		const attempt = socket();
		await room.webSocketMessage(attempt, frame('blocked', nick, 'hello'));
		assert.equal(attempt.frames.at(-1).code, 'reserved_nick', nick);
		assert.equal(attempt.frames.at(-1).requestId, 'blocked');
		assert.equal(attempt.deserializeAttachment().lastMessageAt, 0);
	}
	assert.equal(reader.frames.length, 0);
	assert.equal(h.nextAlarm, null);
	assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM chat_messages').get().n, 0);
	await room.webSocketMessage(
		sender,
		JSON.stringify({
			type: 'message',
			requestId: 'guest',
			nick: 'Swyft',
			text: 'hi swyx',
			owner: true,
			is_owner: 1
		})
	);
	assert.equal(reader.frames[0].message.nick, 'Swyft');
	assert.equal(reader.frames[0].message.owner, false);
});

test('only an exact secret grants the alias, including after hibernation with pre-existing history', async () => {
	const h = roomHarness();
	h.db.exec(
		'CREATE TABLE chat_messages (id TEXT PRIMARY KEY, nick TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL)'
	);
	h.db
		.prepare('INSERT INTO chat_messages VALUES (?, ?, ?, ?)')
		.run('old', 'swyx', 'old message', Date.now() - 1000);
	const secret = 'swyx-test-only';
	h.env.CHAT_OWNER_HANDLE = secret;
	h.env.CHAT_OWNER_SIGNING_KEY = 'test-signing-key';
	const sender = socket();
	const reader = socket();
	h.peers.push(sender, reader);
	let room = new ChatRoom(h.ctx, h.env);
	for (const nick of [secret.toUpperCase(), secret + ' ', ' ' + secret, 'swyx', secret + '1']) {
		await room.webSocketMessage(sender, frame('invalid', nick, 'no'));
		assert.equal(sender.frames.at(-1).code, 'reserved_nick');
	}
	await room.webSocketMessage(
		sender,
		JSON.stringify({
			type: 'message',
			requestId: 'owner',
			ownerHandle: secret,
			text: 'hello'
		})
	);
	assert.equal(sender.frames.at(-1).type, 'ack');
	const live = reader.frames[0].message;
	assert.equal(live.nick, 'swyx');
	assert.equal(live.owner, true);
	assert.deepEqual(
		{ ...h.db.prepare('SELECT nick, is_owner FROM chat_messages WHERE id = ?').get(live.id) },
		{ nick: 'swyx', is_owner: 1 }
	);
	assert.ok(
		!JSON.stringify([sender.frames, reader.frames, sender.deserializeAttachment()]).includes(secret)
	);

	room = new ChatRoom(h.ctx, h.env);
	const [old, replayed] = room.recentMessages();
	assert.equal(old.nick, 'guest');
	assert.equal(old.owner, false);
	assert.deepEqual(replayed, live);
});

test('private verification grants a time-limited token without posting, storing, or notifying', async () => {
	const h = roomHarness();
	const room = new ChatRoom(h.ctx, h.env);
	const sender = socket();
	const reader = socket();
	h.peers.push(sender, reader);
	h.env.CHAT_OWNER_HANDLE = 'swyx-test-only';
	h.env.CHAT_OWNER_SIGNING_KEY = 'test-signing-key';
	await room.webSocketMessage(
		sender,
		JSON.stringify({ type: 'identify', requestId: 'login', ownerHandle: h.env.CHAT_OWNER_HANDLE })
	);
	const { ownerToken } = sender.frames[0];
	assert.match(ownerToken, /^\d{13}\.[a-f0-9]{64}$/);
	assert.equal(reader.frames.length, 0);
	assert.equal(h.nextAlarm, null);
	assert.deepEqual(room.recentMessages(), []);
	const post = (token) =>
		JSON.stringify({ type: 'message', requestId: 'post', ownerToken: token, text: 'hello' });
	await room.webSocketMessage(sender, post(ownerToken + '0'));
	assert.equal(sender.frames.at(-1).code, 'reserved_nick');
	await room.webSocketMessage(sender, post(ownerToken));
	assert.equal(reader.frames[0].message.owner, true);
	assert.equal(reader.frames[0].message.nick, 'swyx');
	assert.ok(
		!JSON.stringify([
			reader.frames,
			room.recentMessages(),
			sender.deserializeAttachment()
		]).includes(ownerToken)
	);
});

test('reply references survive wakeup, while only verified owners can delete or mute', async () => {
	const h = roomHarness();
	h.env.CHAT_OWNER_HANDLE = 'swyx-test-only';
	h.env.CHAT_OWNER_SIGNING_KEY = 'test-signing-key';
	const { issueOwnerToken } = await import('../workers/presence/owner.js');
	const token = issueOwnerToken(h.env, h.env.CHAT_OWNER_HANDLE);
	let room = new ChatRoom(h.ctx, h.env);
	const send = async (input) => {
		const peer = socket();
		h.peers.push(peer);
		await room.webSocketMessage(peer, JSON.stringify({ requestId: 'one', ...input }));
		return peer.frames.at(-1);
	};
	const guest = { type: 'message', nick: 'Alice', text: 'hello' };
	assert.equal((await send({ ...guest, text: 'this is whack. ___' })).type, 'error');
	assert.equal((await send({ ...guest, text: 'my_long___identifier' })).type, 'ack');
	const distinct = await send({ ...guest, nick: 'Ipek' });
	assert.equal((await send({ type: 'mute', ownerToken: token, id: distinct.id })).type, 'ack');
	assert.equal((await send({ ...guest, nick: 'ıpek' })).type, 'ack');
	const original = await send(guest);
	const reply = await send({ ...guest, nick: 'Bob', text: 'hey', replyTo: original.id });
	assert.equal(reply.type, 'ack');
	room = new ChatRoom(h.ctx, h.env);
	assert.equal(room.recentMessages().find((row) => row.id === reply.id).replyTo, original.id);
	const action = { id: original.id, ownerToken: token };
	const variant = await send({ ...guest, nick: 'Straße' });
	assert.equal((await send({ ...action, type: 'mute', id: variant.id })).type, 'ack');
	assert.match((await send({ ...guest, nick: 'STRASSE' })).message, /muted/);
	for (const type of ['delete', 'mute']) {
		assert.equal(
			(await send({ ...action, type, ownerToken: 'invalid', owner: true, nick: 'swyx' })).type,
			'error'
		);
	}
	assert.equal((await send({ ...guest, ownerToken: token })).type, 'ack');
	const ownerMessage = room.recentMessages().find((row) => row.owner);
	assert.equal((await send({ ...action, id: ownerMessage.id, type: 'mute' })).type, 'error');
	assert.equal((await send({ ...action, type: 'mute' })).type, 'ack');
	assert.ok(h.nextAlarm <= Date.now() + 3600000);
	assert.match((await send({ ...guest, nick: 'aLiCe' })).message, /muted/);
	assert.equal((await send({ ...action, type: 'delete' })).type, 'ack');
	assert.ok(
		h.peers.every((peer) =>
			peer.frames.some((frame) => frame.type === 'deleted' && frame.id === original.id)
		)
	);
	assert.equal((await send({ ...guest, nick: 'Bob', replyTo: original.id })).type, 'error');
	assert.equal(
		room.recentMessages().some((row) => row.id === original.id),
		false
	);
	h.db.exec('UPDATE chat_mutes SET until_ms = 0');
	await room.alarm();
	assert.equal(h.db.prepare('SELECT COUNT(*) AS count FROM chat_mutes').get().count, 0);
	assert.equal((await send(guest)).type, 'ack');
});

test('only accepted messages get an excerpt and the temporary preview key stays out of history', async () => {
	const h = roomHarness(),
		sender = socket(),
		requests = [],
		tasks = [];
	h.peers.push(sender);
	h.ctx.waitUntil = (task) => tasks.push(task);
	h.env.PRESENCE_ROOMS = {
		idFromName: (name) => name,
		get: () => ({
			fetch: async (request) => {
				requests.push(await request.json());
				return new Response(null, { status: 204 });
			}
		})
	};
	const room = new ChatRoom(h.ctx, h.env),
		previewKey = crypto.randomUUID();
	const send = (text) =>
		room.webSocketMessage(
			sender,
			JSON.stringify({ ...JSON.parse(frame('draft', 'Bob', text)), previewKey })
		);
	await send('My luckiest break was ___');
	assert.equal(requests.length, 0);
	await send('A\n' + '🙂'.repeat(110));
	await Promise.all(tasks);
	assert.equal(requests.length, 1);
	assert.deepEqual(requests[0], {
		id: sender.frames.at(-1).id,
		nick: 'Bob',
		text: 'A ' + '🙂'.repeat(98),
		key: previewKey
	});
	assert.ok(!JSON.stringify(sender.frames).includes(previewKey));
	assert.ok(
		!JSON.stringify(h.db.prepare('SELECT * FROM chat_messages').all()).includes(previewKey)
	);
});

test('the server rejects every unfinished starter but accepts completed drafts', async () => {
	const { starters } = await import('../src/lib/chat-starters.js');
	for (const [title, section] of [
		['', ''],
		['How to Create Luck', ''],
		['High Value Games', ''],
		['A new essay', 'A section']
	]) {
		for (const { text } of starters(title, section)) {
			assert.ok(parseChatMessage(frame('draft', 'Bob', text)).error, text);
			const filled = text.replaceAll('___', 'something');
			assert.equal(parseChatMessage(frame('done', 'Bob', filled)).text, filled);
		}
	}
});
