<script>
	import { createEventDispatcher, onMount } from 'svelte';
	import { afterNavigate } from '$app/navigation';
	import { SvelteMap } from 'svelte/reactivity';
	import { canonicalPresencePath } from '$lib/read-counter';
	import { capturePresenceAnchor, resolvePresenceAnchor } from '$lib/presence-anchor';
	import { OWNER_NICK } from '$lib/chat-nick';
	import { PRESENCE_NICK_INTERVAL_MS } from '$lib/presence-contracts';
	import {
		PRESENCE_ADMISSION_PREFIX,
		PRESENCE_PREFERENCES_KEY,
		QUIET_PRESENCE,
		PRESENCE_SHARE_CELEBRATION_EVENT,
		PRESENCE_SHARE_REQUEST_EVENT,
		PRESENCE_VISIBILITY_KEY,
		celebrationFrame,
		clearReaderFollow,
		countryFlag,
		countryLabel,
		decideAdmission,
		nicknameFrame,
		pendingReaderFollow,
		parsePresenceFrame,
		positionFrame,
		queueReaderFollow,
		reactionFrame,
		reconnectDelay,
		shouldSendPosition
	} from '$lib/presence-client';

	/** @type {string} */
	export let pageKey;
	/** @type {string} */
	export let nick = '';
	export let ownerToken = '';
	// Preserve the signed host's original deadline through in-tab navigation.
	export let hostingUntil = 0;
	/** @type {number} */
	export let admissionRate = 1;
	const dispatch = createEventDispatcher();

	/** @type {Map<string, import('$lib/presence-client').PresencePeer>} */
	let peers = new SvelteMap();
	/** @type {Map<string, { count: number, title: string }>} */
	let sitePages = new SvelteMap();
	/** @type {Map<string, { key: string, nick: string }>} */
	let siteReaders = new SvelteMap();
	/** @type {WebSocket | null} */
	let socket = null;
	/** @type {string | null} */
	let selfId = null;
	let previewKey = '';
	let hostId = '';
	let officeTimer = 0;
	let lastWave = 0;
	function clearOffice() {
		window.clearTimeout(officeTimer);
		hostId = '';
	}
	/** @param {string} id */
	export function greet(id) {
		if (Date.now() - lastWave < 10_000) return false;
		if (!send(JSON.stringify([1, 'h', id]))) return false;
		lastWave = Date.now();
		return true;
	}
	/** @param {boolean} open */
	export function setOffice(open) {
		if (!open) hostingUntil = 0;
		if (ownerToken) send(JSON.stringify([1, 'a', open]));
	}

	/** @param {string} id @param {number} y */
	function meet(id, y) {
		const heading = Array.from(document.querySelectorAll('article h1, article h2, article h3'))
			.filter((el) => el.getBoundingClientRect().top <= y)
			.pop();
		dispatch('meet', { id, spot: heading?.textContent?.trim().slice(0, 70) || 'this page' });
	}
	/** @type {Intl.DisplayNames | null} */
	let regionNames = null;
	/** @type {{ x: number, y: number, mode: 'd' | 'r' | 't', anchor: import('$lib/presence-client').PresenceAnchor | null, sentAt: number } | null} */
	let lastPosition = null;
	let positionTimer = 0;
	/** @type {{ x: number, y: number } | null} */
	let localTouch = null;
	/** @type {{ x: number, y: number } | null} */
	let lastPointer = null;
	let followScrollArmed = false;
	let armFollowFrame = 0;
	let hidden = false;
	let preferences = QUIET_PRESENCE;
	$: viewing = preferences.cursors || preferences.positions;
	let admitted = false;
	let connected = false;
	let siteSnapshotComplete = false;
	let isMobile = false;
	let reducedMotion = false;
	let stopped = false;
	let clock = Date.now();
	let wave = '';
	let waveTimer = 0;
	let clockTimer = 0;
	$: if (mounted) updateClock(viewing && !hidden);
	/** @param {boolean} active */
	function updateClock(active) {
		window.clearInterval(clockTimer);
		if (active) clockTimer = window.setInterval(() => (clock = Date.now()), 250);
	}
	let viewportTick = 0;
	let reconnectAttempt = 0;
	let celebrated = false;
	let destroyed = false;
	let mounted = false;
	let nickTimer = 0;
	let lastSentNick = '';
	let lastNickAt = 0;
	$: if (mounted && typeof nick === 'string' && typeof ownerToken === 'string') scheduleNick();
	// Reading-only viewers see a rail marker at a desktop reader's shared
	// passage even when their last update came from a mouse or a tap.
	/** @param {import('$lib/presence-client').PresencePeer} peer
	 * @param {import('$lib/presence-client').PresencePreferences} options */
	function visibleMode(peer, options) {
		if (options.positions) return true;
		return options.cursors && peer.mode !== 'r';
	}
	$: peerList = [...peers.values()].filter(
		(peer) => peer.id !== selfId && visibleMode(peer, preferences)
	);
	// Membership changes on joins, leaves and mode changes. Pointer motion
	// alone must not rebuild the sitewide roster or rerender chat.
	$: visibleIds = peerList.map((peer) => peer.id).join(' ');
	$: visibleReaders = new Set(visibleIds.split(' '));
	$: readersByPage = [...siteReaders.entries()].reduce((pages, [id, reader]) => {
		if (id !== selfId) {
			const readers = pages.get(reader.key) || [];
			readers.push({
				id,
				nick: reader.nick,
				canFollow: viewing && (reader.key !== pageKey || visibleReaders.has(id))
			});
			pages.set(reader.key, readers);
		}
		return pages;
	}, /** @type {Map<string, { id: string, nick: string, canFollow: boolean }[]>} */ (new SvelteMap()));
	$: otherPages = [...sitePages.entries()]
		.map(([key, value]) => ({
			key,
			path: canonicalPresencePath(key),
			title: value.title,
			count: Math.max(0, value.count - (key === pageKey ? 1 : 0)),
			readers: readersByPage.get(key) || []
		}))
		.filter((item) => item.path && item.count > 0)
		.sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
	$: dispatch('change', {
		pageKey,
		hidden,
		preferences,
		wave,
		previewKey,
		officeOpen: !!hostId,
		hosting: !!hostId && hostId === selfId,
		verified: !!selfId && siteReaders.get(selfId)?.nick === OWNER_NICK,
		ownerOnline: [...siteReaders.values()].some((reader) => reader.nick === OWNER_NICK),
		admitted,
		connected: connected && siteSnapshotComplete,
		stopped,
		pages: otherPages,
		otherCount: otherPages.reduce((sum, item) => sum + item.count, 0)
	});

	/** @param {import('$lib/presence-client').PresencePeer} peer @param {number} viewportVersion */
	function peerPosition(peer, viewportVersion) {
		viewportVersion;
		const anchored = resolvePresenceAnchor(peer.anchor);
		if (anchored) return anchored;
		const width = Math.max(document.documentElement.scrollWidth, window.innerWidth);
		const height = Math.max(document.documentElement.scrollHeight, window.innerHeight);
		return {
			x: peer.x * width - window.scrollX,
			y: peer.y * height - window.scrollY
		};
	}

	function completeReaderFollow() {
		const target = pendingReaderFollow();
		if (!target || target.pageKey !== pageKey || hidden) return;
		const peer = peers.get(target.id);
		if (!peer || peer.id === selfId || !visibleMode(peer, preferences)) return;
		clearReaderFollow();
		const position = peerPosition(peer, viewportTick);
		window.scrollTo({
			top: Math.max(0, position.y + window.scrollY - window.innerHeight / 2),
			behavior: 'instant'
		});
	}

	/** Jump to a live reader now, or when their destination page has connected. */
	/** @param {string} id @param {string} targetPageKey */
	export function followReader(id, targetPageKey) {
		if (!viewing || hidden || !admitted || !connected || id === selfId) return;
		queueReaderFollow(id, targetPageKey);
		if (targetPageKey === pageKey) {
			completeReaderFollow();
			// A departed reader may remain in the roster briefly.
			clearReaderFollow();
		}
	}

	/** @param {string} country @param {string} name */
	function peerLabel(country, name) {
		return `${name}, ${countryLabel(country, regionNames)} reader`;
	}

	/** @param {string} value */
	function send(value) {
		if (
			!hidden &&
			document.visibilityState === 'visible' &&
			socket?.readyState === WebSocket.OPEN
		) {
			socket.send(value);
			return true;
		}
		return false;
	}

	function syncNick() {
		if (!selfId) return;
		const frame = ownerToken
			? JSON.stringify([1, 'o', ownerToken])
			: nicknameFrame(nick) || nicknameFrame(`reader${selfId.slice(0, 4)}`);
		if (frame && frame !== lastSentNick && send(frame)) {
			lastSentNick = frame;
			lastNickAt = Date.now();
		}
	}

	function scheduleNick() {
		window.clearTimeout(nickTimer);
		const delay = Math.max(500, PRESENCE_NICK_INTERVAL_MS - (Date.now() - lastNickAt) + 50);
		nickTimer = window.setTimeout(syncNick, delay);
	}

	/** @param {number} x @param {number} y @param {'d' | 'r' | 't'} mode @param {number} interval @param {number} movement */
	function sendPosition(x, y, mode, interval, movement) {
		if (
			!preferences.sharing ||
			hidden ||
			document.visibilityState !== 'visible' ||
			socket?.readyState !== WebSocket.OPEN
		)
			return;
		const now = Date.now();
		const next = { x, y };
		window.clearTimeout(positionTimer);
		if (lastPosition && now - lastPosition.sentAt < interval) {
			positionTimer = window.setTimeout(
				() => sendPosition(x, y, mode, interval, movement),
				interval - (now - lastPosition.sentAt)
			);
			return;
		}
		const width = Math.max(document.documentElement.scrollWidth, window.innerWidth);
		const height = Math.max(document.documentElement.scrollHeight, window.innerHeight);
		const anchor = capturePresenceAnchor(
			x * width - window.scrollX,
			y * height - window.scrollY,
			mode === 'r'
		);
		const previousAnchor = lastPosition?.anchor;
		const anchorChanged =
			Boolean(anchor) !== Boolean(previousAnchor) ||
			(anchor &&
				previousAnchor &&
				anchor.some((value, index) =>
					index === 1 || index === 2
						? Math.abs(value - previousAnchor[index]) >= 30
						: value !== previousAnchor[index]
				));
		if (
			lastPosition?.mode === mode &&
			!anchorChanged &&
			!shouldSendPosition(lastPosition, next, now, interval, movement)
		)
			return;
		if (send(positionFrame(x, y, mode, anchor)))
			lastPosition = { ...next, mode, anchor, sentAt: now };
	}

	function sendReadingDepth() {
		if (!preferences.sharing) return;
		const height = Math.max(document.documentElement.scrollHeight, window.innerHeight);
		const depth = (window.scrollY + window.innerHeight / 2) / height;
		sendPosition(0.985, depth, 'r', 1_000, 0.0001);
	}

	function sendViewportPosition() {
		if (!preferences.sharing) return;
		if (isMobile || !lastPointer) {
			sendReadingDepth();
			return;
		}
		const width = Math.max(document.documentElement.scrollWidth, window.innerWidth);
		const height = Math.max(document.documentElement.scrollHeight, window.innerHeight);
		sendPosition(
			(Math.min(window.innerWidth, Math.max(0, lastPointer.x)) + window.scrollX) / width,
			(Math.min(window.innerHeight, Math.max(0, lastPointer.y)) + window.scrollY) / height,
			'd',
			250,
			0.0001
		);
	}

	/** @param {PointerEvent} event */
	function handlePointerMove(event) {
		if (!preferences.sharing || isMobile || event.pointerType === 'touch') return;
		lastPointer = { x: event.clientX, y: event.clientY };
		sendViewportPosition();
	}

	/** @param {TouchEvent} event */
	function handleTouch(event) {
		if (!preferences.sharing) return;
		const touch = event.touches[0] || event.changedTouches[0];
		if (!touch) return;
		const width = Math.max(document.documentElement.scrollWidth, window.innerWidth);
		const height = Math.max(document.documentElement.scrollHeight, window.innerHeight);
		localTouch = { x: touch.clientX, y: touch.clientY };
		sendPosition(
			(touch.clientX + window.scrollX) / width,
			(touch.clientY + window.scrollY) / height,
			't',
			250,
			0.0001
		);
		window.clearTimeout(handleTouch.fadeTimer);
		handleTouch.fadeTimer = window.setTimeout(() => {
			localTouch = null;
			lastPosition = null;
			sendReadingDepth();
		}, 1_500);
	}
	/** @type {number} */
	handleTouch.fadeTimer = 0;

	/** @param {MessageEvent} event */
	function handleMessage(event) {
		if (
			event.currentTarget !== socket ||
			typeof event.data !== 'string' ||
			event.data.length > 8_192
		)
			return;
		let raw;
		try {
			raw = JSON.parse(event.data);
		} catch {
			return;
		}
		const frame = parsePresenceFrame(raw);
		if (!frame) return;
		if (frame.type === 'social') previewKey = frame.key;
		else if (frame.type === 'office') {
			if (frame.id === selfId) hostingUntil = frame.until;
			const remaining = frame.until - Date.now();
			if (remaining <= 0) {
				if (frame.id === hostId) clearOffice();
				return;
			}
			if (frame.id === selfId || siteReaders.get(frame.id)?.nick === OWNER_NICK) {
				clearOffice();
				hostId = frame.id;
				officeTimer = window.setTimeout(clearOffice, Math.min(30 * 60_000, remaining));
			}
		} else if (frame.type === 'hello' || frame.type === 'preview' || frame.type === 'retract')
			dispatch('invite', frame);
		else if (frame.type === 'chatNotice') {
			dispatch('chatNotice', frame.id);
		} else if (frame.type === 'sitePage') {
			sitePages = new SvelteMap(sitePages);
			if (frame.count) sitePages.set(frame.key, { count: frame.count, title: frame.title });
			else sitePages.delete(frame.key);
		} else if (frame.type === 'siteReader') {
			siteReaders = new SvelteMap(siteReaders).set(frame.id, { key: frame.key, nick: frame.nick });
			// Resume only after this new socket has been verified by the Worker.
			if (
				frame.id === selfId &&
				frame.nick === OWNER_NICK &&
				hostingUntil > Date.now() &&
				ownerToken
			)
				send(JSON.stringify([1, 'a', true, hostingUntil]));
		} else if (frame.type === 'siteReaderLeave') {
			siteReaders = new SvelteMap(siteReaders);
			siteReaders.delete(frame.id);
			if (frame.id === hostId) clearOffice();
		} else if (frame.type === 'siteSnapshotComplete') {
			siteSnapshotComplete = true;
			// Snapshots precede this marker. A missing target has left the page.
			if (pendingReaderFollow()?.pageKey === pageKey) clearReaderFollow();
		} else if (frame.type === 'welcome') {
			selfId = frame.selfId;
			peers = new SvelteMap(frame.peers.map((peer) => [peer.id, peer]));
			syncNick();
		} else if (frame.type === 'reaction' && !visibleReaders.has(frame.id)) {
			// Keep an explicit wave visible in the pill even without a cursor.
			wave = frame.reaction;
			window.clearTimeout(waveTimer);
			waveTimer = window.setTimeout(() => (wave = ''), 1800);
		} else if (!viewing) {
			// Chat notices and the reader roster are independent of the cursor layer.
			return;
		} else if (frame.type === 'snapshot') {
			peers = new SvelteMap(peers);
			for (const peer of frame.peers) peers.set(peer.id, peer);
			completeReaderFollow();
		} else if (frame.type === 'join') {
			peers = new SvelteMap(peers).set(frame.peer.id, frame.peer);
			completeReaderFollow();
		} else if (frame.type === 'move') {
			const peer = peers.get(frame.id);
			if (peer)
				peers = new SvelteMap(peers).set(frame.id, {
					...peer,
					x: frame.x,
					y: frame.y,
					mode: frame.mode,
					anchor: frame.anchor,
					updatedAt: frame.now
				});
		} else if (frame.type === 'reaction') {
			const peer = peers.get(frame.id);
			if (peer)
				peers = new SvelteMap(peers).set(frame.id, {
					...peer,
					reaction: frame.reaction,
					reactionAt: frame.now
				});
		} else if (frame.type === 'celebration') {
			const peer = peers.get(frame.id);
			if (peer) peers = new SvelteMap(peers).set(frame.id, { ...peer, celebrationAt: frame.now });
		} else if (frame.type === 'leave') {
			peers = new SvelteMap(peers);
			peers.delete(frame.id);
		}
	}

	/** @param {boolean} immediate */
	function disconnect(immediate = false) {
		connected = false;
		wave = '';
		window.clearTimeout(positionTimer);
		if (pendingReaderFollow()?.pageKey === pageKey) clearReaderFollow();
		const current = socket;
		socket = null;
		if (current && current.readyState < WebSocket.CLOSING)
			current.close(1000, immediate ? 'disabled' : 'hidden');
		peers = new SvelteMap();
		sitePages = new SvelteMap();
		siteReaders = new SvelteMap();
		siteSnapshotComplete = false;
		selfId = null;
		previewKey = '';
		clearOffice();
	}

	function connect() {
		if (
			destroyed ||
			hidden ||
			stopped ||
			!admitted ||
			document.visibilityState !== 'visible' ||
			socket
		)
			return;
		const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
		const url = new URL(
			`${protocol}//${location.host}/api/presence/${encodeURIComponent(pageKey)}`
		);
		if (preferences.cursors || preferences.positions) url.searchParams.set('view', '1');
		if (preferences.sharing) url.searchParams.set('share', '1');
		url.searchParams.set('social', '1');
		const nextSocket = new WebSocket(url.href);
		socket = nextSocket;
		nextSocket.addEventListener('message', handleMessage);
		nextSocket.addEventListener('open', () => {
			if (socket !== nextSocket) return;
			connected = true;
			reconnectAttempt = 0;
			lastPosition = null;
			lastSentNick = '';
			lastNickAt = 0;
			if (preferences.sharing) sendViewportPosition();
		});
		nextSocket.addEventListener('close', (event) => {
			if (socket !== nextSocket) return;
			window.clearTimeout(positionTimer);
			if (pendingReaderFollow()?.pageKey === pageKey) clearReaderFollow();
			socket = null;
			connected = false;
			peers = new SvelteMap();
			sitePages = new SvelteMap();
			siteReaders = new SvelteMap();
			siteSnapshotComplete = false;
			selfId = null;
			previewKey = '';
			clearOffice();
			if (event.code === 1013 || event.code === 1008) {
				stopped = true;
				return;
			}
			if (hidden || document.visibilityState !== 'visible') return;
			const attempt = reconnectAttempt++;
			if (attempt >= 8) {
				stopped = true;
				return;
			}
			window.setTimeout(connect, reconnectDelay(attempt));
		});
		nextSocket.addEventListener('error', () => nextSocket.close());
	}

	function loadPreferences() {
		try {
			const saved = JSON.parse(localStorage.getItem(PRESENCE_PREFERENCES_KEY) || '{}');
			return {
				cursors: saved.cursors === true,
				sharing: saved.sharing === true,
				positions: saved.positions === true
			};
		} catch {
			return QUIET_PRESENCE;
		}
	}

	/** @param {import('$lib/presence-client').PresencePreferences} next */
	export function setPreferences(next, persist = true) {
		const reconnect =
			next.sharing !== preferences.sharing ||
			(next.cursors || next.positions) !== (preferences.cursors || preferences.positions);
		preferences = next;
		try {
			if (persist) localStorage.setItem(PRESENCE_PREFERENCES_KEY, JSON.stringify(next));
		} catch {
			// In-memory choices still work for this page.
		}
		if (!reconnect) return;
		// Cursor sharing belongs to one socket. Closing it also removes our
		// last position from other readers' pages and future snapshots.
		window.clearTimeout(handleTouch.fadeTimer);
		localTouch = lastPointer = null;
		lastPosition = null;
		clearReaderFollow();
		disconnect(true);
		connect();
	}

	/** @param {boolean} nextHidden */
	export function setHidden(nextHidden, persist = true) {
		hidden = nextHidden;
		if (hidden) {
			clearReaderFollow();
			setPreferences(QUIET_PRESENCE, persist);
		}
		try {
			if (persist && hidden) localStorage.setItem(PRESENCE_VISIBILITY_KEY, 'yes');
			else if (persist) localStorage.removeItem(PRESENCE_VISIBILITY_KEY);
		} catch {
			// The in-memory preference still applies when storage is unavailable.
		}
		if (hidden) disconnect(true);
		else {
			stopped = false;
			window.setTimeout(connect, 2_000);
		}
	}

	/** @param {string} reaction */
	export function react(reaction) {
		const frame = reactionFrame(reaction);
		if (frame) send(frame);
	}

	/** @param {MouseEvent} event */
	export function requestShare(event) {
		const button = event.currentTarget;
		const rect = button instanceof HTMLElement ? button.getBoundingClientRect() : null;
		window.dispatchEvent(
			new CustomEvent(PRESENCE_SHARE_REQUEST_EVENT, {
				detail: {
					x: rect ? rect.left + rect.width / 2 : window.innerWidth - 24,
					y: rect ? rect.top : window.innerHeight - 52
				}
			})
		);
	}

	// SvelteKit resets the scroll position before afterNavigate. Wait one
	// frame for that reset's scroll event before accepting subsequent scrolls.
	afterNavigate(() => {
		followScrollArmed = false;
		window.cancelAnimationFrame(armFollowFrame);
		armFollowFrame = window.requestAnimationFrame(() => (followScrollArmed = true));
	});

	onMount(() => {
		// An unrelated navigation must not cause a later surprise jump.
		if (pendingReaderFollow() && pendingReaderFollow()?.pageKey !== pageKey) clearReaderFollow();
		const mobileQuery = matchMedia('(pointer: coarse), (max-width: 700px)');
		const motionQuery = matchMedia('(prefers-reduced-motion: reduce)');
		const updateMedia = () => {
			isMobile = mobileQuery.matches;
			reducedMotion = motionQuery.matches;
		};
		updateMedia();
		mobileQuery.addEventListener('change', updateMedia);
		motionQuery.addEventListener('change', updateMedia);
		try {
			regionNames =
				typeof Intl.DisplayNames === 'function'
					? new Intl.DisplayNames([navigator.language], { type: 'region' })
					: null;
			hidden = localStorage.getItem(PRESENCE_VISIBILITY_KEY) === 'yes';
			preferences = hidden ? QUIET_PRESENCE : loadPreferences();
			const admissionKey = `${PRESENCE_ADMISSION_PREFIX}${pageKey}`;
			const stored = sessionStorage.getItem(admissionKey);
			admitted = decideAdmission(admissionRate, stored);
			if (!stored) sessionStorage.setItem(admissionKey, admitted ? 'yes' : 'no');
		} catch {
			admitted = decideAdmission(admissionRate, null);
		}
		if (
			((!preferences.cursors && !preferences.positions) || hidden || !admitted) &&
			pendingReaderFollow()?.pageKey === pageKey
		)
			clearReaderFollow();

		let hiddenCloseTimer = 0;
		let connectTimer = 0;
		const scheduleInitialConnect = () => {
			window.clearTimeout(connectTimer);
			if (!hidden && admitted && document.visibilityState === 'visible')
				connectTimer = window.setTimeout(connect, 2_000);
		};
		const handleVisibility = () => {
			if (document.visibilityState === 'hidden') {
				window.clearTimeout(connectTimer);
				hiddenCloseTimer = window.setTimeout(() => disconnect(), 30_000);
			} else {
				window.clearTimeout(hiddenCloseTimer);
				scheduleNick();
				if (!socket && !hidden) scheduleInitialConnect();
			}
		};
		/** @param {Event} event */
		const handleViewport = (event) => {
			if (!viewing && !preferences.sharing) return;
			viewportTick += 1;
			if (event.type === 'scroll' && followScrollArmed) cancelPendingFollow();
			sendViewportPosition();
		};
		const cancelPendingFollow = () => {
			if (pendingReaderFollow()?.pageKey === pageKey) clearReaderFollow();
		};
		/** @param {KeyboardEvent} event */
		const handleScrollKey = (event) => {
			if (
				event.target instanceof HTMLElement &&
				event.target.closest('input, textarea, [contenteditable]')
			)
				return;
			if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key))
				cancelPendingFollow();
		};
		const handleCelebration = () => {
			if (!preferences.sharing || celebrated) return;
			celebrated = true;
			send(celebrationFrame());
		};
		/** @param {StorageEvent} event */
		const handleStorage = (event) => {
			if (event.key === PRESENCE_PREFERENCES_KEY || event.key === null)
				setPreferences(hidden ? QUIET_PRESENCE : loadPreferences(), false);
			if (event.key === PRESENCE_VISIBILITY_KEY || event.key === null)
				setHidden(event.newValue === 'yes', false);
		};

		mounted = true;
		scheduleInitialConnect();
		document.addEventListener('visibilitychange', handleVisibility);
		window.addEventListener('pointermove', handlePointerMove, { passive: true });
		window.addEventListener('touchstart', handleTouch, { passive: true });
		window.addEventListener('touchmove', handleTouch, { passive: true });
		window.addEventListener('scroll', handleViewport, { passive: true });
		window.addEventListener('wheel', cancelPendingFollow, { passive: true });
		window.addEventListener('touchstart', cancelPendingFollow, { passive: true });
		window.addEventListener('keydown', handleScrollKey);
		window.addEventListener('resize', handleViewport);
		window.addEventListener(PRESENCE_SHARE_CELEBRATION_EVENT, handleCelebration);
		window.addEventListener('storage', handleStorage);

		return () => {
			mounted = false;
			destroyed = true;
			disconnect(true);
			window.clearTimeout(connectTimer);
			window.clearTimeout(hiddenCloseTimer);
			window.clearTimeout(handleTouch.fadeTimer);
			window.clearTimeout(nickTimer);
			window.clearTimeout(positionTimer);
			window.cancelAnimationFrame(armFollowFrame);
			window.clearTimeout(waveTimer);
			window.clearInterval(clockTimer);
			document.removeEventListener('visibilitychange', handleVisibility);
			window.removeEventListener('pointermove', handlePointerMove);
			window.removeEventListener('touchstart', handleTouch);
			window.removeEventListener('touchmove', handleTouch);
			window.removeEventListener('scroll', handleViewport);
			window.removeEventListener('wheel', cancelPendingFollow);
			window.removeEventListener('touchstart', cancelPendingFollow);
			window.removeEventListener('keydown', handleScrollKey);
			window.removeEventListener('resize', handleViewport);
			window.removeEventListener(PRESENCE_SHARE_CELEBRATION_EVENT, handleCelebration);
			window.removeEventListener('storage', handleStorage);
			mobileQuery.removeEventListener('change', updateMedia);
			motionQuery.removeEventListener('change', updateMedia);
		};
	});
</script>

{#if admitted && viewing && !hidden}
	<div class:reduced={reducedMotion} class="live-presence">
		{#if preferences.positions}<div class="reading-rail" aria-hidden="true"></div>{/if}
		{#each peerList as peer (peer.id)}
			{@const position = peerPosition(peer, viewportTick)}
			{@const readingDepth =
				(position.y + window.scrollY) /
				Math.max(document.documentElement.scrollHeight, window.innerHeight)}
			{@const flag = countryFlag(peer.country)}
			{@const name = siteReaders.get(peer.id)?.nick || `reader${peer.id.slice(0, 4)}`}
			{@const owner = name === OWNER_NICK}
			{@const color = owner ? '#ffd166' : peer.color}
			{@const label = peerLabel(peer.country, owner ? 'swyx, site owner' : name)}
			{#if peer.mode === 'r' || !preferences.cursors}
				<button
					type="button"
					on:click={() => meet(peer.id, position.y)}
					class:owner
					class="rail-marker"
					style={`--presence-y:${Math.min(0.94, Math.max(0.06, readingDepth))};--presence-color:${color}`}
					title={label}
					aria-label={'Wave or say hi to ' + label}
					>{flag}<span class="rail-name" aria-hidden="true">{name}</span></button
				>
			{:else if position.y < 0 || position.y > innerHeight - 21}
				<button
					type="button"
					on:click={() => meet(peer.id, position.y)}
					class:bottom={position.y > innerHeight - 21}
					class:owner
					class="offscreen-marker"
					style={`--presence-x:${Math.min(innerWidth - 36, Math.max(14, position.x))}px;--presence-color:${color}`}
					title={label}
					aria-label={`${label}, ${position.y < 0 ? 'above' : 'below'} the viewport`}
					>{flag} {name}</button
				>
			{:else}
				<span
					class:temporary={peer.mode === 't' && clock - peer.updatedAt < 1_500}
					class:owner
					class="remote-cursor"
					style={`--presence-x:${position.x}px;--presence-y:${position.y}px;--presence-color:${color}`}
					title={label}
					aria-label={label}
				>
					<svg viewBox="0 0 24 28" aria-hidden="true"
						><path d="M2 2v21l5.3-5.2 3.7 8.1 4-1.9-3.7-7.8h7.4L2 2Z" /></svg
					>
					<button
						type="button"
						on:click={() => meet(peer.id, position.y)}
						class:above={position.y > innerHeight - 55}
						class:flip={position.x > innerWidth - 220}
						aria-label={'Wave or say hi to ' + label}
						class="country-tag">{flag} {name}</button
					>
				</span>
			{/if}
			{#if peer.reaction && clock - peer.reactionAt < 1_800}
				<span
					class="peer-reaction"
					style={`--presence-x:${Math.min(innerWidth - 42, Math.max(18, position.x))}px;--presence-y:${Math.min(innerHeight - 44, Math.max(28, position.y))}px`}
					>{peer.reaction}</span
				>
			{/if}
			{#if clock - peer.celebrationAt < 1_400}
				<span
					class="peer-celebration"
					style={`--presence-x:${Math.min(innerWidth - 42, Math.max(18, position.x))}px;--presence-y:${Math.min(innerHeight - 44, Math.max(28, position.y))}px`}
					>✨</span
				>
			{/if}
		{/each}

		{#if localTouch && preferences.cursors}
			<span
				class="local-touch"
				style={`--presence-x:${localTouch.x}px;--presence-y:${localTouch.y}px`}
				aria-hidden="true">◌</span
			>
		{/if}
	</div>
{/if}

<style>
	button {
		font: inherit;
		pointer-events: auto;
		cursor: pointer;
		margin: 0;
		padding: 0;
		color: inherit;
	}
	button:focus-visible {
		outline: 2px solid var(--page-link);
		outline-offset: 2px;
	}
	.live-presence {
		position: fixed;
		inset: 0;
		/* Interactive names must stay below the chat launcher and panel. */
		z-index: 55;
		pointer-events: none;
		font: 600 12px/1.2 var(--font-body);
		color: var(--page-text);
	}
	.remote-cursor {
		position: fixed;
		left: 0;
		top: 0;
		transform: translate3d(var(--presence-x), var(--presence-y), 0);
		transition: transform 220ms linear;
		pointer-events: none;
	}
	.remote-cursor svg {
		width: 18px;
		height: 21px;
		filter: drop-shadow(0 1px 1px rgb(0 0 0 / 0.22));
		fill: var(--presence-color);
		stroke: white;
		stroke-width: 1.5px;
	}
	.country-tag {
		position: absolute;
		left: 14px;
		top: 16px;
		white-space: nowrap;
		border: 1px solid color-mix(in srgb, var(--presence-color) 42%, var(--page-border));
		border-radius: 999px;
		background: var(--page-surface);
		padding: 3px 6px;
		color: var(--page-text);
		box-shadow: 0 2px 8px rgb(15 23 42 / 0.12);
	}
	.owner .country-tag,
	.owner .rail-name,
	.offscreen-marker.owner {
		background: #18261e;
		color: var(--presence-color);
		border-color: var(--presence-color);
	}
	.country-tag.flip {
		left: auto;
		right: 0;
	}
	.country-tag.above {
		top: auto;
		bottom: 16px;
	}
	.reading-rail {
		display: none;
		position: fixed;
		right: 5px;
		top: 8vh;
		bottom: 8vh;
		width: 2px;
		border-radius: 2px;
		background: var(--page-border);
	}
	.rail-marker {
		position: fixed;
		right: 0;
		top: calc(var(--presence-y) * 100vh);
		transform: translateY(-50%);
		width: 24px;
		height: 24px;
		display: grid;
		place-items: center;
		border: 2px solid var(--presence-color);
		border-radius: 50%;
		background: var(--page-surface);
		font-size: 13px;
		box-shadow: 0 2px 8px rgb(15 23 42 / 0.14);
	}
	.rail-name {
		position: absolute;
		right: 24px;
		max-width: 9rem;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		border-radius: 999px;
		background: var(--page-surface);
		padding: 3px 6px;
		font-size: 11px;
		box-shadow: 0 2px 8px rgb(15 23 42 / 0.12);
	}
	.offscreen-marker {
		position: fixed;
		left: var(--presence-x);
		top: 6px;
		transform: translateX(-50%);
		border-bottom: 2px solid var(--presence-color);
		border-radius: 8px;
		background: var(--page-surface);
		padding: 2px 5px;
	}
	.offscreen-marker.bottom {
		top: auto;
		bottom: 6px;
		border-top: 2px solid var(--presence-color);
		border-bottom: 0;
	}
	.peer-reaction,
	.peer-celebration,
	.local-touch {
		position: fixed;
		left: var(--presence-x);
		top: var(--presence-y);
		transform: translate(-50%, -125%);
		font-size: 23px;
		animation: presence-pop 1.4s ease-out both;
	}
	.peer-celebration {
		font-size: 20px;
	}
	.local-touch {
		color: var(--page-accent);
		font-size: 30px;
		animation: touch-fade 1.5s ease-out both;
	}
	@keyframes presence-pop {
		from {
			opacity: 0;
			transform: translate(-50%, -70%) scale(0.65);
		}
		20% {
			opacity: 1;
		}
		to {
			opacity: 0;
			transform: translate(-50%, -190%) scale(1.15);
		}
	}
	@keyframes touch-fade {
		from {
			opacity: 0.75;
			transform: translate(-50%, -50%) scale(0.55);
		}
		to {
			opacity: 0;
			transform: translate(-50%, -50%) scale(1.4);
		}
	}
	.reduced .remote-cursor {
		transition: none;
	}
	.reduced .peer-reaction,
	.reduced .peer-celebration,
	.reduced .local-touch {
		animation: none;
		opacity: 1;
	}
	@media (pointer: coarse), (max-width: 960px) {
		.live-presence {
			position: relative;
			inset: auto;
			z-index: auto;
			margin-top: 1rem;
		}

		.reading-rail {
			display: block;
		}
	}
</style>
