import assert from 'node:assert/strict';
import test from 'node:test';
import { PresenceRoom } from '../workers/presence/index.js';
import { PRESENCE_FRAME_LIMIT, PRESENCE_ROOM_LIMIT } from '../src/lib/presence-contracts.js';

class Socket {
	constructor() {
		this.readyState = 1;
		this.frames = [];
		this.attachment = null;
	}
	accept() {}
	serializeAttachment(value) {
		this.attachment = structuredClone(value);
	}
	deserializeAttachment() {
		return structuredClone(this.attachment);
	}
	send(value) {
		this.frames.push(JSON.parse(value));
	}
	close(code) {
		this.closeCode = code;
		this.readyState = 3;
	}
}

class FakeContext {
	constructor() {
		this.sockets = [];
		this.tags = new Map();
		this.tasks = [];
		this.storage = {
			getAlarm: async () => this.scheduled ?? null,
			setAlarm: async (time) => (this.scheduled = time)
		};
	}
	waitUntil(task) {
		this.tasks.push(task);
	}
	acceptWebSocket(socket, tags = []) {
		this.sockets.push(socket);
		this.tags.set(socket, tags);
	}
	getWebSockets(tag) {
		return tag
			? this.sockets.filter((socket) => this.tags.get(socket)?.includes(tag))
			: this.sockets;
	}
}

function setup() {
	const originalPair = globalThis.WebSocketPair;
	const originalResponse = globalThis.Response;
	const pairs = [];
	globalThis.WebSocketPair = class {
		constructor() {
			this[0] = new Socket();
			this[1] = new Socket();
			pairs.push(this);
		}
	};
	globalThis.Response = class {
		constructor(body, options = {}) {
			this.body = body;
			this.status = options.status ?? 200;
			this.webSocket = options.webSocket;
		}
	};
	return {
		async connect(room, roomName, title = '', extra = '', keys = null, flags = []) {
			const url = new URL('https://presence.internal/connect');
			url.searchParams.set('room', roomName);
			url.searchParams.set('title', title);
			for (const flag of flags) url.searchParams.set(flag, '1');
			if (extra) url.searchParams.set('unused', extra);
			const headers = new Headers({ upgrade: 'websocket' });
			if (keys) {
				headers.set('x-swyx-presence-rate-key', keys.current);
				headers.set('x-swyx-presence-previous-key', keys.previous);
			}
			const response = await room.fetch(new Request(url, { headers }));
			return { response, socket: pairs.at(-1)?.[1] };
		},
		restore() {
			globalThis.WebSocketPair = originalPair;
			globalThis.Response = originalResponse;
		}
	};
}

const framesOf = (socket, type) => socket.frames.filter((frame) => frame[1] === type);

test('nickname and page updates reach the roster while cursor traffic stays page scoped', async () => {
	const ctx = new FakeContext();
	const fixture = setup();
	const oldWarn = console.warn;
	console.warn = () => {};
	try {
		let room = new PresenceRoom(ctx, {});
		const home = (await fixture.connect(room, 'page:home', 'Home')).socket;
		room.webSocketMessage(home, JSON.stringify([1, 'n', 'Ada']));
		const homeId = home.deserializeAttachment().id;
		const article = (await fixture.connect(room, 'article:public-post', 'A post')).socket;
		assert.ok(
			framesOf(article, 'u').some(
				(frame) => JSON.stringify(frame) === JSON.stringify([1, 'u', homeId, 'page:home', 'Ada'])
			)
		);
		const articleId = article.deserializeAttachment().id;
		room.webSocketMessage(article, JSON.stringify([1, 'n', 'Bob']));
		assert.deepEqual(framesOf(home, 'u').at(-1), [1, 'u', articleId, 'article:public-post', 'Bob']);
		room.webSocketMessage(article, JSON.stringify([1, 'n', 'Too fast']));
		assert.equal(article.deserializeAttachment().nick, 'Bob');
		room = new PresenceRoom(ctx, {});
		const later = (await fixture.connect(room, 'page:home', 'Home')).socket;
		assert.ok(framesOf(later, 'u').some((frame) => frame[2] === articleId && frame[4] === 'Bob'));
		room.webSocketMessage(article, '[1,"p",0.2,0.4,"d"]');
		assert.equal(framesOf(home, 'm').length, 0);
		article.readyState = 3;
		room.webSocketClose(article, 1000);
		assert.deepEqual(framesOf(home, 'q').at(-1), [1, 'q', articleId]);
	} finally {
		fixture.restore();
		console.warn = oldWarn;
	}
});

test('content anchors stay page-scoped and survive snapshot and hibernation', async () => {
	const ctx = new FakeContext();
	const fixture = setup();
	const oldWarn = console.warn;
	console.warn = () => {};
	try {
		let room = new PresenceRoom(ctx, {});
		const first = (await fixture.connect(room, 'article:post', 'Post', '', null, ['view', 'share']))
			.socket;
		const otherPage = (
			await fixture.connect(room, 'page:home', 'Home', '', null, ['view', 'share'])
		).socket;
		const samePage = (
			await fixture.connect(room, 'article:post', 'Post', '', null, ['view', 'share'])
		).socket;
		const id = first.deserializeAttachment().id;
		const anchor = [42, 2300, 7500, 4294967295];
		room.webSocketMessage(first, JSON.stringify([1, 'p', 0.2, 0.4, 'd', ...anchor]));
		assert.deepEqual(framesOf(samePage, 'm').at(-1), [1, 'm', id, 0.2, 0.4, 'd', ...anchor]);
		assert.equal(framesOf(otherPage, 'm').length, 0);
		room = new PresenceRoom(ctx, {});
		const later = (await fixture.connect(room, 'article:post', 'Post', '', null, ['view'])).socket;
		assert.deepEqual(
			framesOf(later, 's')
				.find((frame) => frame[2][0][0] === id)[2][0]
				.slice(6),
			anchor
		);
		room.webSocketMessage(first, '[1,"p",0.3,0.5,"d"]');
		assert.equal(first.deserializeAttachment().anchor, undefined);
		assert.deepEqual(framesOf(samePage, 'm').at(-1), [1, 'm', id, 0.3, 0.5, 'd']);
	} finally {
		fixture.restore();
		console.warn = oldWarn;
	}
});

test('internal chat notice reaches connected readers without message content', async () => {
	const ctx = new FakeContext();
	const fixture = setup();
	const oldWarn = console.warn;
	console.warn = () => {};
	try {
		const room = new PresenceRoom(ctx, {});
		const home = (await fixture.connect(room, 'page:home', 'Home')).socket;
		const article = (await fixture.connect(room, 'article:public-post', 'Post')).socket;
		const id = '00000000-0000-4000-8000-000000000001';
		const result = await room.fetch(
			new Request('https://presence.internal/chat-notification', { method: 'POST', body: id })
		);
		assert.equal(result.status, 204);
		assert.deepEqual(framesOf(home, 'z').at(-1), [1, 'z', id]);
		assert.deepEqual(framesOf(article, 'z').at(-1), [1, 'z', id]);
		const bad = await room.fetch(
			new Request('https://presence.internal/chat-notification', {
				method: 'POST',
				body: 'message text'
			})
		);
		assert.equal(bad.status, 400);
	} finally {
		fixture.restore();
		console.warn = oldWarn;
	}
});

test('sitewide counts include each admitted socket while cursors stay within a public page', async () => {
	const ctx = new FakeContext();
	const fixture = setup(ctx);
	const oldWarn = console.warn;
	console.warn = () => {};
	try {
		let room = new PresenceRoom(ctx, {});
		const home1 = (
			await fixture.connect(room, 'page:home', 'Home', 'secret-query', null, ['view', 'share'])
		).socket;
		const home2 = (await fixture.connect(room, 'page:home', 'Home', '', null, ['view', 'share']))
			.socket;
		const article = (await fixture.connect(room, 'article:public-post', 'A public article')).socket;

		assert.deepEqual(framesOf(home1, 'g')[0], [1, 'g', 'page:home', 1, 'Home']);
		assert.ok(home1.frames.some((frame) => frame[1] === 'g' && frame.length === 2));
		assert.ok(
			article.frames.some(
				(frame) => JSON.stringify(frame) === JSON.stringify([1, 'g', 'page:home', 2, 'Home'])
			)
		);
		assert.ok(
			article.frames.some(
				(frame) =>
					JSON.stringify(frame) ===
					JSON.stringify([1, 'g', 'article:public-post', 1, 'A public article'])
			)
		);
		assert.equal(framesOf(article, 's').length, 0);
		assert.equal(framesOf(article, 'j').length, 0);
		assert.ok(!JSON.stringify(article.frames).includes('secret-query'));

		room.webSocketMessage(home1, '[1,"p",0.2,0.4,"d"]');
		room.webSocketMessage(home1, '[1,"r","👋"]');
		assert.equal(framesOf(home2, 'm').length, 1);
		assert.equal(framesOf(home2, 'r').length, 1);
		assert.equal(framesOf(article, 'm').length, 0);
		assert.equal(framesOf(article, 'r').length, 0);

		// Reconstruction after hibernation retains tags and per-socket attachments.
		room = new PresenceRoom(ctx, {});
		room.webSocketMessage(article, '[1,"p",0.3,0.7,"d"]');
		assert.equal(framesOf(home1, 'm').length, 0);
		home1.readyState = 3;
		room.webSocketClose(home1, 1000);
		assert.ok(
			article.frames.some(
				(frame) => JSON.stringify(frame) === JSON.stringify([1, 'g', 'page:home', 1, 'Home'])
			)
		);
		assert.equal(framesOf(home2, 'l').length, 1);
		assert.equal(framesOf(article, 'l').length, 0);
		home2.readyState = 3;
		room.webSocketClose(home2, 1000);
		assert.ok(
			article.frames.some(
				(frame) => JSON.stringify(frame) === JSON.stringify([1, 'g', 'page:home', 0])
			)
		);
		assert.equal(room.sitewideCounts().get('article:public-post').count, 1);
	} finally {
		fixture.restore();
		console.warn = oldWarn;
	}
});

test('legacy sockets without consent are excluded during worker-first rollout', async () => {
	const ctx = new FakeContext();
	const legacy = new Socket();
	legacy.serializeAttachment({
		id: 'legacy',
		country: 'XX',
		color: '#2563EB',
		x: 0.5,
		y: 0.5,
		mode: 'd'
	});
	ctx.acceptWebSocket(legacy);
	const fixture = setup(ctx);
	const oldWarn = console.warn;
	console.warn = () => {};
	try {
		const room = new PresenceRoom(ctx, {});
		const current = (await fixture.connect(room, 'page:home', 'Home')).socket;
		assert.equal(framesOf(current, 's').length, 0);
		assert.equal(framesOf(legacy, 'j').length, 0);
		room.webSocketMessage(legacy, '[1,"p",0.1,0.2,"d"]');
		room.webSocketMessage(current, '[1,"p",0.3,0.4,"d"]');
		assert.equal(framesOf(current, 'm').length, 0);
		assert.equal(framesOf(legacy, 'm').length, 0);
	} finally {
		fixture.restore();
		console.warn = oldWarn;
	}
});

test('registered page and article with the same slug have separate roster rows and cursors', async () => {
	const ctx = new FakeContext();
	const fixture = setup(ctx);
	const oldWarn = console.warn;
	console.warn = () => {};
	try {
		const room = new PresenceRoom(ctx, {});
		const page = (await fixture.connect(room, 'page:home', 'Homepage', '', null, ['view', 'share']))
			.socket;
		const article = (await fixture.connect(room, 'article:home', 'The home essay')).socket;
		assert.ok(
			article.frames.some(
				(frame) => JSON.stringify(frame) === JSON.stringify([1, 'g', 'page:home', 1, 'Homepage'])
			)
		);
		assert.ok(
			article.frames.some(
				(frame) =>
					JSON.stringify(frame) === JSON.stringify([1, 'g', 'article:home', 1, 'The home essay'])
			)
		);
		assert.equal(framesOf(article, 's').length, 0);
		room.webSocketMessage(page, '[1,"p",0.2,0.4,"d"]');
		assert.equal(framesOf(article, 'm').length, 0);
		page.readyState = 3;
		room.webSocketClose(page, 1000);
		assert.deepEqual(framesOf(article, 'g').at(-1), [1, 'g', 'page:home', 0]);
		assert.equal(room.sitewideCounts().get('article:home').count, 1);
	} finally {
		fixture.restore();
		console.warn = oldWarn;
	}
});

test('the latest validated page title survives its reader leaving and hibernation', async () => {
	const ctx = new FakeContext();
	const fixture = setup(ctx);
	const oldWarn = console.warn;
	console.warn = () => {};
	try {
		let room = new PresenceRoom(ctx, {});
		const first = (
			await fixture.connect(room, 'article:post', 'Original title', '', null, ['view', 'share'])
		).socket;
		const second = (await fixture.connect(room, 'article:post', 'Updated title')).socket;
		assert.deepEqual(framesOf(first, 'g').at(-1), [1, 'g', 'article:post', 2, 'Updated title']);
		ctx.sockets.reverse();
		room = new PresenceRoom(ctx, {});
		const third = (await fixture.connect(room, 'article:post', '')).socket;
		assert.deepEqual(
			framesOf(third, 'g').find((frame) => frame[2] === 'article:post'),
			[1, 'g', 'article:post', 3, 'Updated title']
		);
		room = new PresenceRoom(ctx, {});
		second.readyState = 3;
		room.webSocketClose(second, 1000);
		assert.deepEqual(framesOf(first, 'g').at(-1), [1, 'g', 'article:post', 2, 'Updated title']);
		first.readyState = 3;
		room.webSocketClose(first, 1000);
		assert.deepEqual(framesOf(third, 'g').at(-1), [1, 'g', 'article:post', 1, 'Updated title']);
	} finally {
		fixture.restore();
		console.warn = oldWarn;
	}
});

test('old page tags do not imply permission to see or share positions', async () => {
	const ctx = new FakeContext();
	const fixture = setup(ctx);
	const oldWarn = console.warn;
	console.warn = () => {};
	try {
		let room = new PresenceRoom(ctx, {});
		const earlier = (await fixture.connect(room, 'page:home', 'Home')).socket;
		const earlierState = earlier.deserializeAttachment();
		earlierState.pageKey = 'home';
		delete earlierState.cursorTag;
		earlier.serializeAttachment(earlierState);
		room = new PresenceRoom(ctx, {});
		const current = (await fixture.connect(room, 'page:home', 'Home')).socket;
		assert.equal(framesOf(current, 's').length, 0);
		room.webSocketMessage(earlier, '[1,"p",0.1,0.2,"d"]');
		room.webSocketMessage(current, '[1,"p",0.3,0.4,"d"]');
		assert.equal(framesOf(current, 'm').length, 0);
		assert.equal(framesOf(earlier, 'm').length, 0);
	} finally {
		fixture.restore();
		console.warn = oldWarn;
	}
});

test('per-page and sitewide limits reject excess sockets, not unrelated pages', async () => {
	const ctx = new FakeContext();
	const fixture = setup(ctx);
	const oldWarn = console.warn;
	console.warn = () => {};
	try {
		const room = new PresenceRoom(ctx, {});
		for (let i = 0; i < PRESENCE_ROOM_LIMIT; i++) {
			assert.equal((await fixture.connect(room, 'page:home')).response.status, 101);
		}
		const fullPage = await fixture.connect(room, 'page:home');
		assert.equal(fullPage.socket.closeCode, 1013);
		const otherPage = await fixture.connect(room, 'page:about');
		assert.equal(otherPage.socket.closeCode, undefined);

		while (ctx.sockets.length < 1_024) {
			const socket = new Socket();
			socket.serializeAttachment({
				id: `fill${ctx.sockets.length}`,
				pageKey: 'page:about',
				roomTag: 'unrelated'
			});
			ctx.acceptWebSocket(socket, ['unrelated']);
		}
		const fullSite = await fixture.connect(room, 'page:ideas');
		assert.equal(fullSite.socket.closeCode, 1013);
	} finally {
		fixture.restore();
		console.warn = oldWarn;
	}
});

test('per-address cap survives hibernation, page changes, and midnight key rotation', async () => {
	const ctx = new FakeContext();
	const fixture = setup(ctx);
	const oldWarn = console.warn;
	console.warn = () => {};
	try {
		let room = new PresenceRoom(ctx, {});
		const yesterday = 'a'.repeat(64);
		const today = 'b'.repeat(64);
		const beforeYesterday = 'c'.repeat(64);
		for (let i = 0; i < 64; i++) {
			const { socket } = await fixture.connect(room, `article:post-${i}`, '', '', {
				current: yesterday,
				previous: beforeYesterday
			});
			assert.equal(socket.closeCode, undefined);
		}
		room = new PresenceRoom(ctx, {});
		const rejected = await fixture.connect(room, 'page:home', '', '', {
			current: today,
			previous: yesterday
		});
		assert.equal(rejected.socket.closeCode, 1013);
		const other = await fixture.connect(room, 'page:home', '', '', {
			current: 'd'.repeat(64),
			previous: 'e'.repeat(64)
		});
		assert.equal(other.socket.closeCode, undefined);
		assert.ok(!JSON.stringify(other.socket.frames).includes(yesterday));
		assert.ok(!JSON.stringify(other.socket.frames).includes(today));

		const closed = ctx.sockets[0];
		closed.readyState = 3;
		room.webSocketClose(closed, 1000);
		const afterClose = await fixture.connect(room, 'page:about', '', '', {
			current: today,
			previous: yesterday
		});
		assert.equal(afterClose.socket.closeCode, undefined);
		const malformed = await fixture.connect(room, 'page:home', '', '', {
			current: '192.0.2.1',
			previous: yesterday
		});
		assert.equal(malformed.response.status, 400);
	} finally {
		fixture.restore();
		console.warn = oldWarn;
	}
});

test('sitewide frames preserve validated keys and trim public titles to the frame budget', async () => {
	const ctx = new FakeContext();
	const fixture = setup(ctx);
	const oldWarn = console.warn;
	console.warn = () => {};
	try {
		const room = new PresenceRoom(ctx, {});
		const ordinary = (await fixture.connect(room, 'article:public-post', '🌲'.repeat(80))).socket;
		const titleFrame = framesOf(ordinary, 'g').find((frame) => frame.length > 2);
		assert.ok(new TextEncoder().encode(JSON.stringify(titleFrame)).length <= PRESENCE_FRAME_LIMIT);
		assert.ok(titleFrame[4].length > 0);
		const longKey = 'a'.repeat(140);
		const long = (await fixture.connect(room, `article:${longKey}`, 'Title')).socket;
		const longFrame = framesOf(long, 'g').find((frame) => frame[2] === `article:${longKey}`);
		assert.deepEqual(longFrame, [1, 'g', `article:${longKey}`, 1]);
		assert.ok(new TextEncoder().encode(JSON.stringify(longFrame)).length < 8_192);
		const rejected = await fixture.connect(room, 'article:public-post?secret=1');
		assert.equal(rejected.response.status, 400);
	} finally {
		fixture.restore();
		console.warn = oldWarn;
	}
});

test('only a signed owner session can claim the gold roster name, including in snapshots', async () => {
	const { issueOwnerToken, validOwnerToken } = await import('../workers/presence/owner.js');
	const env = { CHAT_OWNER_HANDLE: 'swyx-test-only', CHAT_OWNER_SIGNING_KEY: 'test-signing-key' };
	const token = issueOwnerToken(env, env.CHAT_OWNER_HANDLE);
	assert.ok(!validOwnerToken({ ...env, CHAT_OWNER_HANDLE: 'rotated' }, token));
	assert.ok(!validOwnerToken(env, token.replace(/^\d{13}/, '1000000000000')));
	const fixture = setup();
	const ctx = new FakeContext();
	const oldWarn = console.warn;
	console.warn = () => {};
	try {
		let room = new PresenceRoom(ctx, env);
		const sender = (await fixture.connect(room, 'page:home')).socket;
		const reader = (await fixture.connect(room, 'page:about')).socket;
		const id = sender.deserializeAttachment().id;
		room.webSocketMessage(
			sender,
			JSON.stringify([1, 'o', token.slice(0, -1) + (token.endsWith('a') ? 'b' : 'a')])
		);
		assert.ok(!sender.deserializeAttachment().owner);
		room.webSocketMessage(sender, JSON.stringify([1, 'o', token]));
		assert.deepEqual(framesOf(reader, 'u').at(-1), [1, 'u', id, 'page:home', 'swyx', true]);
		assert.ok(!JSON.stringify([sender.deserializeAttachment(), reader.frames]).includes(token));
		room = new PresenceRoom(ctx, env);
		const next = (await fixture.connect(room, 'page:home')).socket;
		assert.deepEqual(
			framesOf(next, 'u').find((row) => row[2] === id),
			[1, 'u', id, 'page:home', 'swyx', true]
		);
		await Promise.all(ctx.tasks);
		assert.equal(ctx.scheduled, Number(token.split('.')[0]));
		const expired = sender.deserializeAttachment();
		expired.ownerUntil = Date.now() - 1;
		sender.serializeAttachment(expired);
		await room.alarm();
		assert.equal(sender.deserializeAttachment().owner, false);
		assert.notEqual(framesOf(reader, 'u').at(-1)[4], 'swyx');
		room.webSocketMessage(sender, JSON.stringify([1, 'n', 'Ada']));
		assert.deepEqual(framesOf(reader, 'u').at(-1), [1, 'u', id, 'page:home', 'Ada']);
	} finally {
		fixture.restore();
		console.warn = oldWarn;
	}
});

test('viewing and sharing are separately enforced for movement, roster and snapshots', async () => {
	const ctx = new FakeContext();
	const fixture = setup();
	try {
		const room = new PresenceRoom(ctx, {});
		const join = async (...flags) =>
			(await fixture.connect(room, 'page:home', 'Home', '', null, flags)).socket;
		const quiet = await join();
		const viewer = await join('view');
		const sharer = await join('share');
		const other = await join('share');
		const late = await join('view');
		assert.equal(framesOf(late, 's').length, 2);
		assert.equal(framesOf(quiet, 's').length, 0);
		assert.equal(framesOf(quiet, 'j').length, 0);
		assert.equal(framesOf(quiet, 'u').length, 4);
		for (const socket of [quiet, viewer, sharer])
			room.webSocketMessage(socket, '[1,"p",0.4,0.6,"r"]');
		assert.equal(framesOf(late, 'm').length, 1);
		assert.equal(framesOf(viewer, 'm').length, 1);
		assert.equal(framesOf(quiet, 'm').length, 0);
		assert.equal(framesOf(other, 'm').length, 0);
		assert.equal(quiet.deserializeAttachment().mode, 'd');
		assert.equal(viewer.deserializeAttachment().mode, 'd');
		sharer.readyState = 3;
		room.webSocketClose(sharer, 1000);
		assert.equal(framesOf(late, 'l').length, 1);
		assert.equal(framesOf(quiet, 'l').length, 0);
	} finally {
		fixture.restore();
	}
});

test('targeted waves and excerpts require a live sender in the same room, even after hibernation', async () => {
	const fixture = setup(),
		ctx = new FakeContext();
	try {
		let room = new PresenceRoom(ctx, {});
		const connect = async (key, flags = ['social']) =>
			(await fixture.connect(room, key, '', '', null, flags)).socket;
		const from = await connect('page:home');
		const to = await connect('page:home');
		const elsewhere = await connect('page:about');
		const old = await connect('page:home', []);
		const key = framesOf(from, 'i')[0][2];
		assert.ok(!JSON.stringify([to.frames, from.deserializeAttachment()]).includes(key));
		const wave = (target) =>
			room.webSocketMessage(from, JSON.stringify([1, 'h', target.deserializeAttachment().id]));
		wave(elsewhere);
		wave(from);
		wave(old);
		wave(to);
		room = new PresenceRoom(ctx, {});
		wave(to);
		assert.deepEqual(framesOf(to, 'h'), [[1, 'h', from.deserializeAttachment().id]]);
		assert.equal(framesOf(elsewhere, 'h').length + framesOf(old, 'h').length, 0);
		const id = crypto.randomUUID();
		const preview = (data) =>
			room.fetch(
				new Request('https://presence.internal/chat-preview', {
					method: 'POST',
					body: JSON.stringify({ id, ...data })
				})
			);
		const data = { key, nick: 'Alice', text: 'hi' };
		assert.equal((await preview(data)).status, 204);
		assert.deepEqual(framesOf(to, 'v'), [[1, 'v', id, 'Alice', 'hi']]);
		for (const other of [old, elsewhere]) {
			assert.equal(framesOf(other, 'v').length, 0);
			assert.deepEqual(framesOf(other, 'z'), [[1, 'z', id]]);
		}
		assert.equal(framesOf(from, 'v').length, 0);
		await preview({ deleted: true });
		assert.deepEqual(framesOf(to, 'x'), [[1, 'x', id]]);
		from.close(1000);
		await preview(data);
		assert.equal(framesOf(to, 'v').length, 1);
		assert.equal(framesOf(to, 'z').length, 1);
	} finally {
		fixture.restore();
	}
});

test('only verified office hours reach readers and disappear on expiry', async () => {
	const { issueOwnerToken } = await import('../workers/presence/owner.js');
	const env = { CHAT_OWNER_HANDLE: 'fixture', CHAT_OWNER_SIGNING_KEY: 'local-test' };
	const fixture = setup(),
		ctx = new FakeContext();
	try {
		const room = new PresenceRoom(ctx, env);
		const connect = async (key) =>
			(await fixture.connect(room, key, '', '', null, ['social'])).socket;
		const host = await connect('page:home'),
			guest = await connect('page:about');
		const send = (...parts) => room.webSocketMessage(host, JSON.stringify([1, ...parts]));
		send('a', true);
		assert.equal(framesOf(guest, 'a').length, 0);
		send('o', issueOwnerToken(env, 'fixture'));
		assert.equal(framesOf(host, 'u').at(-1)[5], true);
		send('a', true);
		const { id, officeUntil, ownerUntil } = host.deserializeAttachment();
		assert.ok(
			officeUntil > Date.now() &&
				officeUntil <= ownerUntil &&
				officeUntil <= Date.now() + 30 * 60_000
		);
		assert.deepEqual(framesOf(guest, 'a'), [[1, 'a', id, officeUntil]]);
		const resumed = await connect('page:about');
		room.webSocketMessage(resumed, JSON.stringify([1, 'o', issueOwnerToken(env, 'fixture')]));
		room.webSocketMessage(resumed, JSON.stringify([1, 'a', true, officeUntil]));
		assert.equal(resumed.deserializeAttachment().officeUntil, officeUntil);
		room.webSocketMessage(resumed, JSON.stringify([1, 'a', false]));
		assert.equal(resumed.deserializeAttachment().officeUntil, 0);
		const late = await connect('page:about');
		assert.deepEqual(framesOf(late, 'a'), [[1, 'a', id, officeUntil]]);
		host.serializeAttachment({ ...host.deserializeAttachment(), officeUntil: Date.now() - 1 });
		await room.alarm();
		assert.deepEqual(framesOf(guest, 'a').at(-1), [1, 'a', id, 0]);
		assert.equal(host.deserializeAttachment().owner, true);
		await Promise.all(ctx.tasks);
	} finally {
		fixture.restore();
	}
});
