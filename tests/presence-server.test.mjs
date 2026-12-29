import test from 'node:test';
import assert from 'node:assert/strict';

import {
	isAllowedPresenceRequest,
	normalizeCountryCode,
	presenceRoomTitle,
	resolvePresenceRoom
} from '../src/lib/presence-server.js';
import { PresenceRoom } from '../workers/presence/index.js';

const manifest = {
	generatedAt: new Date(),
	blogposts: [
		{ slug: 'home', title: 'Home article', isPrivate: false },
		{ slug: 'public-post', title: 'Public', isPrivate: false },
		{ slug: 'private-post', title: 'Private', isPrivate: true }
	]
};

test('presence rooms are restricted to registered pages and public manifest articles', () => {
	assert.equal(resolvePresenceRoom(manifest, 'home'), 'page:home');
	assert.equal(resolvePresenceRoom(manifest, 'page:home'), 'page:home');
	assert.equal(resolvePresenceRoom(manifest, 'article:home'), 'article:home');
	assert.equal(resolvePresenceRoom(manifest, 'public-post'), 'article:public-post');
	assert.equal(resolvePresenceRoom(manifest, 'article:public-post'), 'article:public-post');
	assert.equal(resolvePresenceRoom(manifest, 'private-post'), null);
	assert.equal(resolvePresenceRoom(manifest, 'article:private-post'), null);
	assert.equal(resolvePresenceRoom(manifest, 'page:public-post'), null);
	assert.equal(resolvePresenceRoom(manifest, 'article:made-up-post'), null);
	assert.equal(resolvePresenceRoom(manifest, 'other:home'), null);
	assert.equal(resolvePresenceRoom(manifest, '../api'), null);
	assert.equal(resolvePresenceRoom(manifest, 'made-up-post'), null);
});

test('renamed articles use their public slug for both presence clients', () => {
	const posts = { ...manifest, blogposts: [{ slug: 'luck', title: 'How to Create Luck' }] };
	assert.equal(resolvePresenceRoom(posts, 'luck'), 'article:luck');
	assert.equal(resolvePresenceRoom(posts, 'article:luck'), 'article:luck');
});

test('room titles distinguish the registered homepage from an article named home', () => {
	assert.equal(presenceRoomTitle(manifest, 'page:home'), 'Shawn @swyx Wang');
	assert.equal(presenceRoomTitle(manifest, 'article:home'), 'Home article');
	assert.equal(presenceRoomTitle(manifest, 'article:public-post'), 'Public');
	assert.equal(presenceRoomTitle(manifest, 'article:private-post'), '');
	assert.equal(presenceRoomTitle(manifest, 'page:public-post'), '');
});

test('country normalization reveals only an ISO-shaped country code', () => {
	assert.equal(normalizeCountryCode('us'), 'US');
	assert.equal(normalizeCountryCode('GB'), 'GB');
	assert.equal(normalizeCountryCode('USA'), 'XX');
	assert.equal(normalizeCountryCode(undefined), 'XX');
});

test('presence ingress requires a same-origin browser WebSocket upgrade', () => {
	const headers = {
		origin: 'https://www.swyx.io',
		upgrade: 'websocket',
		'user-agent': 'Mozilla/5.0',
		'sec-fetch-site': 'same-origin'
	};
	assert.equal(
		isAllowedPresenceRequest(new Request('https://www.swyx.io/api/presence/home', { headers })),
		true
	);
	assert.equal(
		isAllowedPresenceRequest(
			new Request('https://www.swyx.io/api/presence/home', {
				headers: { ...headers, origin: 'https://evil.example' }
			})
		),
		false
	);
	assert.equal(
		isAllowedPresenceRequest(
			new Request('https://www.swyx.io/api/presence/home', {
				headers: { ...headers, 'user-agent': 'Googlebot' }
			})
		),
		false
	);
});

test('presence room reciprocates valid close frames without echoing the peer reason', () => {
	const replies = [];
	const socket = {
		close(code, reason) {
			replies.push([code, reason]);
		},
		deserializeAttachment() {
			return { id: 'ephemeral-peer' };
		}
	};
	const room = new PresenceRoom({ getWebSockets: () => [] }, {});

	room.webSocketClose(socket, 1000, 'private peer reason', true);
	room.webSocketClose(socket, 1006, '', false);

	assert.deepEqual(replies, [[1000, '']]);
});

test('connection telemetry is exact and affected sockets are counted once across hibernation', async () => {
	const increments = [];
	const pending = [];
	const database = {
		prepare() {
			return {
				bind(...args) {
					increments.push(args);
					return { async run() {} };
				}
			};
		}
	};
	const ctx = {
		getWebSockets: () => [],
		waitUntil(promise) {
			pending.push(promise);
		}
	};
	const room = new PresenceRoom(ctx, { READ_COUNTERS: database });
	const oldWarn = console.warn;
	console.warn = () => {};
	try {
		for (let i = 0; i < 3; i++) {
			room.report('attempts');
			room.report('connections');
		}
		let attachment = { id: 'test-only' };
		const socket = {
			deserializeAttachment: () => attachment,
			serializeAttachment(value) {
				attachment = value;
			},
			close() {}
		};
		for (const instance of [room, new PresenceRoom(ctx, { READ_COUNTERS: database })]) {
			instance.rateStates.set('test-only', {
				tokens: 0,
				replenishedAt: Date.now() + 60000,
				violations: 0
			});
			instance.webSocketMessage(socket, '');
			instance.webSocketMessage(socket, '');
		}
		await Promise.all(pending);
		const total = (kind) =>
			increments.filter((row) => row[1] === kind).reduce((n, row) => n + row[2], 0);
		assert.equal(total('connections'), 3);
		assert.equal(total('attempts'), 3);
		assert.equal(total('rateLimitedConnections'), 1);
		assert.ok(increments.every((row) => row.length === 3 && typeof row[0] === 'number'));
		assert.doesNotMatch(JSON.stringify(increments), /test-only/);
	} finally {
		console.warn = oldWarn;
	}
});
