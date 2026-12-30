<script>
	import { onMount, tick } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { resolve } from '$app/paths';
	import { QUIET_PRESENCE, PRESENCE_REACTIONS } from '$lib/presence-client';
	import {
		hasPromptBlank,
		CHAT_NICK_LIMIT,
		OWNER_NICK,
		isReservedChatNick,
		normalizeGuestNick
	} from '$lib/chat-nick';
	import ChatInvites from './ChatInvites.svelte';
	import { pageStarters, starters } from '$lib/chat-starters';
	import { replyAlerts } from '$lib/chat-alerts';
	/** @type {(id:string)=>boolean} */
	export let onGreet = () => false;
	/** @type {(open:boolean)=>void} */
	export let onOffice = () => {};
	/** @type {ChatInvites | undefined} */
	let invitations;
	/** @param {string} id @param {string} spot */
	export function meet(id, spot) {
		invitations?.meet(id, spot);
	}
	/** @param {import('$lib/presence-client').PresenceFrame} frame */
	export function invite(frame) {
		if (frame.type === 'preview') noteMessage(frame.id);
		invitations?.invite(frame);
	}
	const alerts = replyAlerts();
	let offerAlerts = false;
	let alertsOn = false;
	let canAlert = false;
	let invitesOn = true;
	const invitesKey = 'swyx:chat:invitations:v1';
	function toggleInvites() {
		invitesOn = !invitesOn;
		try {
			localStorage.setItem(invitesKey, invitesOn ? 'on' : 'off');
		} catch {
			/* Session only. */
		}
	}
	async function enableAlerts() {
		offerAlerts = false;
		alertsOn = await alerts.enable();
		canAlert = alerts.available();
		notice = alertsOn
			? 'Reply alerts on while this tab is open.'
			: 'Reply alerts unavailable. Check browser permissions.';
	}
	function chatUnattended() {
		return collapsed || showReaders || document.hidden || !document.hasFocus();
	}
	function watchReplies() {
		return alertsOn && alerts.watching;
	}
	function disableAlerts() {
		alertsOn = false;
		alerts.disable();
		if (collapsed) disconnect();
	}
	/** @param {string} name @param {string} parent */
	async function compose(name, parent) {
		// A deliberate reply changes the target, never the text of an existing draft.
		if (parent && !pending) replyTo = parent;
		else if (name && !draft && !pending && !replyTo) draft = '@' + name + ' ';
		if (collapsed) await openChat();
		else if (showReaders) await toggleReaders();
		composer?.focus({ preventScroll: true });
	}

	/** @type {boolean} */
	export let collapsed = true;
	/** @type {boolean} */
	export let allowSidebar = true;
	/** @type {string} */
	export let nick = '';
	export let ownerToken = '';
	/** @type {import('$lib/presence-client').PresenceSummary} */
	export let presence = {
		pageKey: null,
		preferences: QUIET_PRESENCE,
		ownerOnline: false,
		wave: '',
		hidden: false,
		admitted: false,
		connected: false,
		stopped: false,
		pages: [],
		otherCount: 0
	};
	/** @type {(hidden: boolean) => void} */
	export let onPresenceVisibility = () => {};
	/** @type {(preferences: import('$lib/presence-client').PresencePreferences) => void} */
	export let onPresencePreferences = () => {};
	/** @type {(reaction: string) => void} */
	export let onPresenceReaction = () => {};
	/** @type {(event: MouseEvent) => void} */
	export let onPresenceShare = () => {};
	/** @type {(id: string, pageKey: string) => void} */
	export let onFollowReader = () => {};

	/** @typedef {{ id: string, nick: string, owner?: boolean, replyTo?: string, text: string, createdAt: number }} ChatMessage */
	/** @typedef {{ x: number, y: number, width: number, height: number }} Geometry */
	/** @type {ChatMessage[]} */
	let messages = [];
	/** @type {WebSocket | null} */
	let socket = null;
	/** @type {{ requestId: string, text: string | null, action?: string } | null} */
	let pending = null;
	/** @type {HTMLButtonElement | undefined} */
	let launcher;
	/** @type {HTMLElement | undefined} */
	let panel;
	/** @type {HTMLElement | undefined} */
	let log;
	/** @type {HTMLFormElement | undefined} */
	let form;
	/** @type {HTMLTextAreaElement | undefined} */
	let composer;
	/** @type {HTMLElement | undefined} */
	let readerPanel;
	/** @type {HTMLDetailsElement | undefined} */
	let infoMenu;
	/** @type {HTMLButtonElement | undefined} */
	let readerToggle;
	let ready = false;
	let status = 'Connecting';
	let error = '';
	// Only a confirmed guest nick or a signed proof leaves this component.
	let nickDraft = '';
	let privateNick = false;
	let expiryOwnerTimer = 0;
	let draft = '';
	let replyTo = '';
	let notice = '';
	let now = Date.now();
	const openKey = 'swyx:chat:open:v1';
	$: hereCount = presence.pages.find((page) => page.key === presence.pageKey)?.count ?? 0;
	$: replyParent = messages.find((message) => message.id === replyTo);
	/** @param {number} timestamp @param {number} current */
	function age(timestamp, current) {
		const minutes = Math.floor((current - timestamp) / 60000);
		if (minutes < 1) return 'just now';
		if (minutes < 60) return minutes + 'm ago';
		return Math.floor(minutes / 60) + 'h ago';
	}

	/** @param {keyof import('$lib/presence-client').PresencePreferences} key @param {boolean} enabled */
	function setPreference(key, enabled) {
		onPresencePreferences({ ...presence.preferences, [key]: enabled });
	}

	function saveChatChoice() {
		try {
			localStorage.setItem(openKey, collapsed ? 'closed' : 'open');
		} catch {
			// Keep the choice for this visit when storage is disabled.
		}
	}

	/** @param {'delete'|'mute'} action @param {ChatMessage} message */
	function moderate(action, message) {
		if (!ownerToken || pending || socket?.readyState !== WebSocket.OPEN) return;
		if (
			!window.confirm(
				action === 'delete'
					? 'Delete this message for everyone?'
					: 'Mute everyone using the guest nickname “' + message.nick + '” for one hour?'
			)
		)
			return;
		const requestId = crypto.randomUUID();
		pending = { requestId, text: null, action };
		error = notice = '';
		socket.send(JSON.stringify({ type: action, requestId, id: message.id, ownerToken }));
	}

	let quickMessages = starters('', '');
	// The same TOC tracks the active heading on scroll. Observe it only
	// while the suggestion buttons are actually on screen.
	/** @param {HTMLElement} node @param {string|null} pageKey */
	function watchSection(node, pageKey) {
		/** @type {MutationObserver | undefined} */
		let observer;
		function refresh() {
			quickMessages = pageStarters();
		}
		function observe() {
			observer?.disconnect();
			refresh();
			const toc = node.ownerDocument.querySelector('.floating-toc');
			if (!toc) return;
			observer = new MutationObserver(refresh);
			observer.observe(toc, {
				subtree: true,
				attributes: true,
				attributeFilter: ['aria-current'],
				childList: true
			});
		}
		observe();
		return {
			/** @param {string|null} next */ update(next) {
				if (next === pageKey) return;
				pageKey = next;
				observe();
			},
			destroy: () => observer?.disconnect()
		};
	}
	let reconnectAttempt = 0;
	let reconnectTimer = 0;
	let expiryTimer = 0;
	let destroyed = false;
	let showReaders = false;
	let showTimestamps = false;
	let readingExpanded = false;
	let unread = 0;
	/** @type {Set<string>} */
	const seenMessageIds = new SvelteSet();
	$: unreadLabel = `${unread} unread ${unread === 1 ? 'message' : 'messages'}`;
	let previousLogScroll = 0;
	let wasAtLogBottom = true;
	let followLogEnd = true;
	let logAnchor = 0;
	let logWidth = 0;
	let logHeight = 0;
	// A reader can scroll between a ResizeObserver callback and the next paint.
	// Ignore only the offset the observer actually wrote.
	let restoredLogTop = -1;
	let logUserScrolling = false;
	let logUserScrollTimer = 0;
	$: readerStatus = presence.hidden
		? 'Live readers hidden'
		: !presence.pageKey || !presence.admitted || presence.stopped
			? 'Live readers unavailable'
			: !presence.connected
				? 'Connecting readers…'
				: `${presence.otherCount} other ${presence.otherCount === 1 ? 'reader' : 'readers'} online`;
	$: launcherStatus = presence.hidden
		? 'Readers hidden'
		: presence.connected
			? hereCount
				? hereCount + (hereCount === 1 ? ' reader here' : ' readers here')
				: `${presence.otherCount} ${presence.otherCount === 1 ? 'reader' : 'readers'}`
			: 'Live readers';
	const retentionMs = 48 * 60 * 60 * 1000;
	const geometryKey = 'swyx:chat:geometry:v1';
	let wideLayout = false;
	/** @type {Geometry} */
	let geometry = { x: 0, y: 0, width: 0, height: 0 };
	/** @type {Geometry} */
	let preferredGeometry = geometry;
	/** @type {{ pointerId: number, kind: 'move' | 'resize', x: number, y: number, geometry: Geometry } | null} */
	let gesture = null;

	function viewport() {
		const visual = window.visualViewport;
		return {
			x: visual?.offsetLeft ?? 0,
			y: visual?.offsetTop ?? 0,
			width: visual?.width ?? window.innerWidth,
			height: visual?.height ?? window.innerHeight
		};
	}

	/** @param {Geometry} value */
	function clampGeometry(value) {
		const view = viewport();
		const margin = 8;
		const maxWidth = Math.max(1, view.width - margin * 2);
		const maxHeight = Math.max(1, view.height - margin * 2);
		const width = Math.min(maxWidth, Math.max(Math.min(268, maxWidth), value.width));
		const height = Math.min(maxHeight, Math.max(Math.min(340, maxHeight), value.height));
		return {
			x: Math.max(view.x + margin, Math.min(value.x, view.x + view.width - width - margin)),
			y: Math.max(view.y + margin, Math.min(value.y, view.y + view.height - height - margin)),
			width,
			height
		};
	}

	/** Keep the persistent reader pill clear when restoring an older saved window. */
	/** @param {Geometry} value */
	function restoreGeometry(value) {
		const box = clampGeometry(value);
		const view = viewport();
		const safeBottom = view.y + view.height - 68;
		if (box.x + box.width > view.x + view.width - 200 && box.y + box.height > safeBottom) {
			box.height = Math.min(box.height, Math.max(1, safeBottom - view.y - 8));
			box.y = Math.min(box.y, safeBottom - box.height);
		}
		return box;
	}

	/** @param {boolean} wide */
	function defaultGeometry(wide) {
		const view = viewport();
		const width = wide && allowSidebar ? 268 : view.width >= 800 ? 540 : 320;
		const bottom = !wide && view.width < 500 ? 68 : 16;
		const height = Math.min(
			wide && allowSidebar ? 500 : view.width >= 800 ? 520 : 460,
			view.height - bottom - 8
		);
		return clampGeometry({
			x: view.x + 16,
			y: view.y + view.height - height - bottom,
			width,
			height
		});
	}

	/** @param {boolean} wide */
	function loadGeometry(wide) {
		try {
			const saved = JSON.parse(
				localStorage.getItem(`${geometryKey}:${wide ? 'wide' : 'standard'}`) || 'null'
			);
			if (
				saved &&
				['x', 'y', 'width', 'height'].every((key) =>
					Number.isFinite(/** @type {Record<string, unknown>} */ (saved)[key])
				)
			)
				return saved;
		} catch {
			// Use the default window position when storage is unavailable.
		}
		return defaultGeometry(wide);
	}

	function rememberGeometry() {
		preferredGeometry = { ...geometry };
		try {
			localStorage.setItem(
				`${geometryKey}:${wideLayout ? 'wide' : 'standard'}`,
				JSON.stringify(preferredGeometry)
			);
		} catch {
			// The window remains movable when storage is unavailable.
		}
	}

	function toggleChatWidth() {
		const expanded = geometry.width >= 500;
		geometry = restoreGeometry({
			...geometry,
			width: expanded ? (wideLayout ? 268 : 320) : 540,
			height: expanded ? geometry.height : Math.max(geometry.height, 520)
		});
		rememberGeometry();
	}

	function syncViewport() {
		if (gesture) return;
		const wide = matchMedia('(min-width: 1500px)').matches;
		if (wide !== wideLayout) {
			wideLayout = wide;
			preferredGeometry = loadGeometry(wide);
		}
		geometry = restoreGeometry(preferredGeometry);
	}

	/** @param {PointerEvent} event @param {'move' | 'resize'} kind */
	function startGesture(event, kind) {
		if (event.button !== 0 || gesture) return;
		const handle = /** @type {HTMLElement} */ (event.currentTarget);
		event.preventDefault();
		handle.setPointerCapture(event.pointerId);
		gesture = { pointerId: event.pointerId, kind, x: event.clientX, y: event.clientY, geometry };
	}

	/** @param {PointerEvent} event */
	function moveGesture(event) {
		if (!gesture || event.pointerId !== gesture.pointerId) return;
		const dx = event.clientX - gesture.x;
		const dy = event.clientY - gesture.y;
		geometry = clampGeometry(
			gesture.kind === 'move'
				? { ...gesture.geometry, x: gesture.geometry.x + dx, y: gesture.geometry.y + dy }
				: {
						...gesture.geometry,
						width: gesture.geometry.width + dx,
						height: gesture.geometry.height + dy
					}
		);
	}

	/** @param {PointerEvent} event */
	function finishGesture(event) {
		if (!gesture || event.pointerId !== gesture.pointerId) return;
		gesture = null;
		if (matchMedia('(min-width: 1500px)').matches === wideLayout) {
			rememberGeometry();
			geometry = clampGeometry(preferredGeometry);
		} else syncViewport();
	}

	/** @param {KeyboardEvent} event @param {'move' | 'resize'} kind */
	function geometryKeydown(event, kind) {
		const step = event.shiftKey ? 48 : 12;
		const dx = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0;
		const dy = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0;
		if (!dx && !dy) return;
		event.preventDefault();
		event.stopPropagation();
		geometry = clampGeometry(
			kind === 'move'
				? { ...geometry, x: geometry.x + dx, y: geometry.y + dy }
				: { ...geometry, width: geometry.width + dx, height: geometry.height + dy }
		);
		rememberGeometry();
	}

	/** @param {unknown} value @returns {value is ChatMessage} */
	function isMessage(value) {
		if (!value || typeof value !== 'object') return false;
		const message = /** @type {Record<string, unknown>} */ (value);
		return (
			typeof message.id === 'string' &&
			typeof message.nick === 'string' &&
			typeof message.text === 'string' &&
			typeof message.createdAt === 'number' &&
			Number.isFinite(message.createdAt)
		);
	}

	/** @param {number} now */
	function expireMessages(now = Date.now()) {
		messages = messages.filter((message) => message.createdAt > now - retentionMs);
		window.clearTimeout(expiryTimer);
		const nextExpiry = Math.min(...messages.map((message) => message.createdAt + retentionMs));
		if (Number.isFinite(nextExpiry)) {
			expiryTimer = window.setTimeout(() => expireMessages(), Math.max(0, nextExpiry - now));
		}
	}

	async function scrollLatest() {
		followLogEnd = true;
		await tick();
		if (log) {
			log.scrollTop = log.scrollHeight;
			restoredLogTop = log.scrollTop;
		}
	}

	function trackLogScroll() {
		if (
			!log ||
			(!logUserScrolling &&
				((restoredLogTop >= 0 && Math.abs(log.scrollTop - restoredLogTop) < 1) ||
					log.clientWidth !== logWidth ||
					log.clientHeight !== logHeight))
		)
			return;
		const maxScroll = log.scrollHeight - log.clientHeight;
		if (maxScroll <= 2 && !followLogEnd) return;
		followLogEnd = maxScroll - log.scrollTop <= 2;
		if (!followLogEnd) logAnchor = log.scrollTop;
		restoredLogTop = log.scrollTop;
	}

	function noteLogUserScroll() {
		logUserScrolling = true;
		window.clearTimeout(logUserScrollTimer);
		logUserScrollTimer = window.setTimeout(() => {
			logUserScrolling = false;
			if (log && followLogEnd) log.scrollTop = log.scrollHeight;
		}, 150);
	}

	/** @param {KeyboardEvent} event */
	function noteLogKeyScroll(event) {
		if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key))
			noteLogUserScroll();
	}

	/** Keep the newest message in view when the window changes size, unless the reader scrolled up. */
	/** @param {HTMLElement} node */
	function keepLogPosition(node) {
		logWidth = node.clientWidth;
		logHeight = node.clientHeight;
		const observer = new ResizeObserver(() => {
			logWidth = node.clientWidth;
			logHeight = node.clientHeight;
			// Changing the viewport can dispatch resize before the previous
			// scroll event. Preserve a reader who just went back to the start.
			if (
				!logUserScrolling &&
				followLogEnd &&
				restoredLogTop > 1 &&
				node.scrollTop < 1 &&
				node.scrollHeight > node.clientHeight + 2
			) {
				logAnchor = 0;
				followLogEnd = false;
			}
			if (!logUserScrolling) node.scrollTop = followLogEnd ? node.scrollHeight : logAnchor;
			restoredLogTop = node.scrollTop;
		});
		observer.observe(node);
		return {
			destroy: () => {
				observer.disconnect();
				window.clearTimeout(logUserScrollTimer);
				logUserScrolling = false;
				restoredLogTop = -1;
			}
		};
	}

	/** @param {MessageEvent} event */
	function receive(event) {
		if (typeof event.data !== 'string' || event.data.length > 600_000) return;
		let frame;
		try {
			frame = JSON.parse(event.data);
		} catch {
			return;
		}
		if (!frame || typeof frame !== 'object') return;
		if (frame.type === 'history' && Array.isArray(frame.messages)) {
			messages = frame.messages.filter(isMessage).slice(-150);
			for (const message of messages) rememberMessage(message.id);
			expireMessages();
			void scrollLatest();
		} else if (frame.type === 'message' && isMessage(frame.message)) {
			if (!messages.some((message) => message.id === frame.message.id)) {
				if (alertsOn && frame.message.replyTo && chatUnattended())
					alerts.notify(frame.message.replyTo, () => {
						void openChat();
					});
				noteMessage(frame.message.id);
				messages = [...messages, frame.message].slice(-150);
				expireMessages();
				void scrollLatest();
			}
		} else if (frame.type === 'deleted') {
			messages = messages.filter((message) => message.id !== frame.id);
		} else if (frame.type === 'ack' && pending && frame.requestId === pending.requestId) {
			if (pending.text !== null) {
				if (typeof frame.id === 'string' && alerts.acknowledge(frame.id)) offerAlerts = true;
				replyTo = '';
				if (draft.trim() === pending.text) draft = '';
			}
			if (pending.action)
				notice = pending.action === 'mute' ? 'Nickname muted for one hour.' : 'Message deleted.';
			if (typeof frame.ownerToken === 'string') {
				ownerToken = frame.ownerToken;
				nickDraft = OWNER_NICK;
				privateNick = false;
				window.clearTimeout(expiryOwnerTimer);
				expiryOwnerTimer = window.setTimeout(
					clearIdentity,
					Math.max(0, Number(ownerToken.split('.')[0]) - Date.now())
				);
			}
			pending = null;
			error = '';
		} else if (frame.type === 'error' && typeof frame.message === 'string') {
			if (!frame.requestId || frame.requestId === pending?.requestId) pending = null;
			if (frame.code === 'reserved_nick' && ownerToken) clearIdentity();
			error = frame.message;
		}
	}

	/** @param {string} id */
	function rememberMessage(id) {
		seenMessageIds.add(id);
		const oldest = seenMessageIds.values().next().value;
		if (seenMessageIds.size > 512 && oldest) seenMessageIds.delete(oldest);
	}

	/** @param {string} id */
	export function noteMessage(id) {
		if (seenMessageIds.has(id)) return;
		rememberMessage(id);
		if (collapsed || showReaders || document.visibilityState !== 'visible') unread += 1;
	}

	function disconnect() {
		window.clearTimeout(reconnectTimer);
		const current = socket;
		socket = null;
		if (current && current.readyState < WebSocket.CLOSING) current.close(1000, 'closed');
		if (pending) {
			pending = null;
			error = 'Your message may not have sent. Check recent messages before trying again.';
		}
	}

	function connect() {
		if (destroyed || (collapsed && !watchReplies()) || socket) return;
		status = reconnectAttempt ? 'Reconnecting' : 'Connecting';
		const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
		const next = new WebSocket(`${protocol}//${location.host}/api/chat`);
		socket = next;
		next.addEventListener('message', receive);
		next.addEventListener('open', () => {
			if (socket !== next) return;
			status = 'Connected';
			reconnectAttempt = 0;
		});
		next.addEventListener('close', () => {
			if (socket !== next) return;
			socket = null;
			status = 'Offline';
			if (pending) {
				pending = null;
				error = 'Your message may not have sent. Check recent messages before trying again.';
			}
			if (destroyed || (collapsed && !watchReplies()) || reconnectAttempt >= 8) return;
			const delay = Math.min(30_000, 1_000 * 2 ** reconnectAttempt++);
			reconnectTimer = window.setTimeout(connect, delay);
		});
		next.addEventListener('error', () => next.close());
	}

	let openedFromSettings = false;
	/** @type {HTMLButtonElement | undefined} */
	let settingsButton;

	async function openChat(readers = false) {
		openedFromSettings = readers;
		showReaders = readers;
		geometry = restoreGeometry(preferredGeometry);
		collapsed = false;
		now = Date.now();
		if (!showReaders) saveChatChoice();
		if (!showReaders && document.visibilityState === 'visible') unread = 0;
		reconnectAttempt = 0;
		if (!readers) connect();
		await tick();
		if (showReaders) focusReaderSettings();
		else panel?.focus({ preventScroll: true });
	}

	/** @param {boolean} remember */
	async function closeChat(remember = true) {
		collapsed = true;
		showReaders = false;
		if (remember && !openedFromSettings) saveChatChoice();
		if (!watchReplies()) disconnect();
		await tick();
		(openedFromSettings ? settingsButton : launcher)?.focus({ preventScroll: true });
	}

	/** @param {MouseEvent} event */
	function followReaderPage(event) {
		if (
			event.defaultPrevented ||
			event.button !== 0 ||
			event.metaKey ||
			event.ctrlKey ||
			event.shiftKey ||
			event.altKey
		)
			return;
		showReaders = false;
		void closeChat(false);
	}

	/** @param {MouseEvent} event @param {string} id @param {string} pageKey */
	function followReader(event, id, pageKey) {
		if (
			event.defaultPrevented ||
			event.button !== 0 ||
			event.metaKey ||
			event.ctrlKey ||
			event.shiftKey ||
			event.altKey
		)
			return;
		showReaders = false;
		if (pageKey === presence.pageKey) {
			event.preventDefault();
			// Closing the chat can change the reading column on wide screens.
			void closeChat(false).then(() => requestAnimationFrame(() => onFollowReader(id, pageKey)));
		} else {
			onFollowReader(id, pageKey);
			void closeChat(false);
		}
	}

	/** @param {SubmitEvent} event */
	function sendMessage(event) {
		event.preventDefault();
		if (draft.trim()) submitChat(draft.trim());
	}

	/** @param {string | null} text */
	function submitChat(text) {
		if (!nickDraft.trim() || pending || socket?.readyState !== WebSocket.OPEN) return;
		if (text === null && !privateNick) return;
		if (text && hasPromptBlank(text)) return;
		notice = '';
		commitGuest();
		const requestId = crypto.randomUUID();
		pending = { requestId, text };
		error = '';
		const identity = ownerToken
			? { ownerToken }
			: privateNick
				? { ownerHandle: nickDraft }
				: { nick };
		socket.send(
			JSON.stringify({
				type: text === null ? 'identify' : 'message',
				requestId,
				...identity,
				text,
				...(text && presence.previewKey && !presence.hidden
					? { previewKey: presence.previewKey }
					: {}),
				...(text && replyTo ? { replyTo } : {})
			})
		);
	}

	/** @param {KeyboardEvent} event */
	function keydown(event) {
		if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented) {
			// Let the share menu handle Escape before dismissing the chat behind it.
			if (document.querySelector('[data-share-ui][role="menu"]')) return;
			event.preventDefault();
			event.stopPropagation();
			if (infoMenu?.open) {
				infoMenu.open = false;
				infoMenu.querySelector('summary')?.focus();
				return;
			}
			void closeChat();
		}
	}

	/** @param {PointerEvent} event */
	function closeInfoOutside(event) {
		if (infoMenu?.open && event.target instanceof Node && !infoMenu.contains(event.target)) {
			infoMenu.open = false;
		}
	}

	function focusReaderSettings() {
		const first = /** @type {HTMLElement | null | undefined} */ (
			readerPanel?.querySelector('input, a, button:not([disabled])')
		);
		(first ?? readerPanel)?.focus({ preventScroll: true });
	}

	async function toggleReaders() {
		if (!showReaders) {
			previousLogScroll = log?.scrollTop ?? 0;
			wasAtLogBottom = !log || log.scrollHeight - log.clientHeight - log.scrollTop <= 2;
			showReaders = true;
			await tick();
			focusReaderSettings();
			return;
		}
		showReaders = false;
		openedFromSettings = false;
		if (!socket) connect();
		saveChatChoice();
		if (document.visibilityState === 'visible') unread = 0;
		followLogEnd = wasAtLogBottom;
		logAnchor = previousLogScroll;
		await tick();
		if (log) log.scrollTop = wasAtLogBottom ? log.scrollHeight : previousLogScroll;
		readerToggle?.focus({ preventScroll: true });
	}

	/** @param {KeyboardEvent} event */
	function composerKeydown(event) {
		if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
			event.preventDefault();
			form?.requestSubmit();
		}
	}

	/** @param {string} text */
	async function quickMessage(text) {
		if (draft) return;
		draft = text;
		await tick();
		composer?.focus();
		const blank = draft.indexOf('___');
		composer?.setSelectionRange(blank, blank + 3);
	}

	/** @param {number} timestamp */
	function formatTime(timestamp) {
		return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
	}

	/** @param {Event} event */
	function editNick(event) {
		nickDraft = /** @type {HTMLInputElement} */ (event.currentTarget).value;
		// Once private, deleting a prefix must never publish the remainder.
		privateNick = !!nickDraft && (privateNick || isReservedChatNick(nickDraft));
		if (privateNick || !nickDraft) setGuest('');
		error = '';
	}

	/** @param {string} value */
	function setGuest(value) {
		nick = normalizeGuestNick(value) || '';
		try {
			if (nick) localStorage.setItem('swyx:chat:nick:v1', nick);
			else localStorage.removeItem('swyx:chat:nick:v1');
		} catch {
			// Guest nicknames also work without browser storage.
		}
	}

	function commitGuest() {
		if (!privateNick && !ownerToken) setGuest(nickDraft);
	}

	function clearIdentity() {
		window.clearTimeout(expiryOwnerTimer);
		ownerToken = '';
		nickDraft = '';
		privateNick = false;
		setGuest('');
		error = '';
	}

	/** @param {KeyboardEvent} event */
	function nickKeydown(event) {
		if (event.key !== 'Enter' || event.isComposing) return;
		event.preventDefault();
		if (privateNick) submitChat(null);
		else commitGuest();
		composer?.focus();
	}

	onMount(() => {
		canAlert = alerts.available();
		alertsOn = alerts.load();
		try {
			invitesOn = localStorage.getItem(invitesKey) !== 'off';
		} catch {
			/* Browser storage disabled. */
		}
		wideLayout = matchMedia('(min-width: 1500px)').matches;
		collapsed = true;
		preferredGeometry = loadGeometry(wideLayout);
		try {
			collapsed = localStorage.getItem(openKey) !== 'open';
			nickDraft = normalizeGuestNick(localStorage.getItem('swyx:chat:nick:v1')) || '';
		} catch {
			// Guest nicknames also work without browser storage.
		}
		geometry = restoreGeometry(preferredGeometry);
		if (ownerToken) nickDraft = OWNER_NICK;
		else {
			if (!nickDraft) nickDraft = `reader${Math.floor(1000 + Math.random() * 9000)}`;
			commitGuest();
		}
		const ageTimer = window.setInterval(() => {
			if (!collapsed && !showReaders) now = Date.now();
		}, 30_000);
		ready = true;
		if (!collapsed) connect();
		const onVisibility = () => {
			if (document.visibilityState === 'visible') {
				expireMessages();
				if (!collapsed && !showReaders) unread = 0;
			}
		};
		const onBlur = () => {
			if (!gesture) return;
			gesture = null;
			if (matchMedia('(min-width: 1500px)').matches === wideLayout) {
				rememberGeometry();
				geometry = clampGeometry(preferredGeometry);
			} else syncViewport();
		};
		document.addEventListener('visibilitychange', onVisibility);
		window.addEventListener('resize', syncViewport);
		window.addEventListener('blur', onBlur);
		window.visualViewport?.addEventListener('resize', syncViewport);
		window.visualViewport?.addEventListener('scroll', syncViewport);
		return () => {
			window.clearTimeout(expiryOwnerTimer);
			ownerToken = '';
			window.clearInterval(ageTimer);
			destroyed = true;
			disconnect();
			alerts.close();
			window.clearTimeout(expiryTimer);
			document.removeEventListener('visibilitychange', onVisibility);
			window.removeEventListener('resize', syncViewport);
			window.removeEventListener('blur', onBlur);
			window.visualViewport?.removeEventListener('resize', syncViewport);
			window.visualViewport?.removeEventListener('scroll', syncViewport);
		};
	});
</script>

<svelte:window on:pointerdown={closeInfoOutside} />

{#if ready}
	<ChatInvites
		bind:this={invitations}
		{presence}
		{collapsed}
		enabled={invitesOn}
		greet={onGreet}
		{compose}
	/>
	<div class="chat-launcher">
		<button
			type="button"
			bind:this={settingsButton}
			aria-label="Live reader settings"
			title="Live reader settings"
			aria-describedby="chat-reader-summary"
			aria-expanded={!collapsed && showReaders}
			aria-controls="chat-readers"
			on:click={() => (collapsed ? openChat(true) : showReaders ? closeChat() : toggleReaders())}
		>
			<span
				class:online={presence.connected && !presence.hidden}
				class="launcher-dot"
				aria-hidden="true"
			></span>
			{launcherStatus}{#if presence.wave}<span role="status"> {presence.wave}</span>{/if}
		</button>
		<button
			type="button"
			bind:this={launcher}
			aria-label={collapsed && presence.officeOpen && !ownerToken
				? 'Ask swyx in public chat'
				: collapsed || showReaders
					? 'Open swyx.irc chat'
					: 'Close swyx.irc chat'}
			aria-describedby="chat-reader-summary"
			aria-expanded={!collapsed && !showReaders}
			aria-controls="live-chat"
			title={presence.officeOpen
				? 'swyx is taking questions in public chat'
				: 'Public chat across swyx.io'}
			on:click={() =>
				collapsed && presence.officeOpen && !ownerToken
					? compose(OWNER_NICK, '')
					: collapsed
						? openChat()
						: showReaders
							? toggleReaders()
							: closeChat()}
		>
			{#if presence.officeOpen && !ownerToken && collapsed}Ask swyx{:else if presence.hosting && collapsed}Hosting{:else if collapsed && hereCount && invitesOn && !unread}Say
				hi{:else}Chat{/if}{#if unread}<span class="unread-badge" aria-hidden="true"
					>{unread > 99 ? '99+' : unread}</span
				>{/if}
		</button>
		<span id="chat-reader-summary" class="visually-hidden" aria-live="polite"
			>{readerStatus}{unread ? ' · ' + unreadLabel : ''}</span
		>
	</div>
	{#if !collapsed}
		<!-- Escape dismisses the region when focus is inside it. -->
		<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
		<section
			id="live-chat"
			class="chat"
			style:--chat-height={geometry.height + 'px'}
			class:chat-rail={geometry.width >= 500 && geometry.height >= 350}
			class:chat-compact={geometry.height < 350}
			class:chat-tiny={geometry.height < 260}
			style="left: {geometry.x}px; top: {geometry.y}px; width: {geometry.width}px; height: {geometry.height}px"
			aria-labelledby="chat-title"
			tabindex="-1"
			bind:this={panel}
			on:keydown={keydown}
		>
			<span id="chat-window-help" class="visually-hidden"
				>Use arrow keys to move or resize the window; hold Shift for larger steps.</span
			>
			<div class="chat-titlebar">
				<h2 id="chat-title" class="visually-hidden">swyx.irc</h2>
				<button
					type="button"
					class="chat-drag-handle"
					aria-label="Move chat window"
					aria-describedby="chat-window-help"
					title="Drag or use arrow keys to move chat"
					on:pointerdown={(event) => startGesture(event, 'move')}
					on:pointermove={moveGesture}
					on:pointerup={finishGesture}
					on:pointercancel={finishGesture}
					on:lostpointercapture={finishGesture}
					on:keydown={(event) => geometryKeydown(event, 'move')}
				>
					<span class="chat-grip" aria-hidden="true">⠿</span>
					<span class="chat-title-copy" aria-hidden="true">
						<span class="chat-name"
							>{#if showReaders}Live readers{:else}<span>#</span> swyx.irc{/if}</span
						>
						<span class="chat-status" title={showReaders ? readerStatus : status}>
							<span
								class:online={showReaders ? presence.connected : status === 'Connected'}
								aria-hidden="true">●</span
							>
						</span>
					</span>
				</button>
				<span class="visually-hidden" aria-live="polite">{showReaders ? readerStatus : status}</span
				>
				{#if wideLayout}
					<button
						type="button"
						class="chat-width"
						aria-label={geometry.width >= 500 ? 'Make chat compact' : 'Expand chat'}
						title={geometry.width >= 500 ? 'Make chat compact' : 'Expand chat'}
						on:click={toggleChatWidth}>{geometry.width >= 500 ? '↙' : '↗'}</button
					>
				{/if}
				<details class="chat-notice" bind:this={infoMenu}>
					<summary aria-label="Chat information" title="Chat information and reply alerts"
						>⋯</summary
					>
					<div class="chat-notice-menu">
						{#if presence.verified && ownerToken && presence.previewKey}
							<button type="button" on:click={() => onOffice(!presence.hosting)}
								>{presence.hosting ? 'End office hours' : 'Start office hours · 30 min'}</button
							>
						{/if}
						{#if canAlert}
							<label
								><input
									type="checkbox"
									checked={alertsOn}
									on:change={(event) => {
										event.currentTarget.checked = alertsOn;
										if (alertsOn) disableAlerts();
										else void enableAlerts();
									}}
								/> Direct reply alerts while this tab is open</label
							>
						{/if}

						<p>
							Public sitewide chat. Readers on this page may see a short preview. Gold marks the
							site owner. Other nicknames are unverified and visible with your page. Messages
							disappear after 48 hours. Backups may persist up to 30 days.
						</p>
						<label
							><input type="checkbox" bind:checked={showTimestamps} /> Show exact timestamps</label
						>
					</div>
				</details>
				<button
					type="button"
					class="chat-close"
					aria-label="Close chat"
					on:click={() => closeChat()}>×</button
				>
			</div>
			<div class="presence-bar">
				<button
					type="button"
					aria-controls="chat-readers"
					aria-expanded={showReaders}
					on:click={toggleReaders}
				>
					{showReaders ? '← Chat' : 'Reader settings'}
				</button>
				{#if presence.pageKey || presence.hidden}
					<button type="button" on:click={() => onPresenceVisibility(!presence.hidden)}>
						{presence.hidden ? 'Show live readers' : 'Hide live readers'}
					</button>
				{/if}
			</div>
			<div class="chat-stage">
				{#if showReaders}
					<div
						id="chat-readers"
						class="chat-readers"
						role="region"
						aria-label="Live readers"
						tabindex="-1"
						bind:this={readerPanel}
					>
						<p class="readers-heading">{readerStatus}</p>
						{#if presence.hidden}
							<p>Your tab is off the reader list. Chat still works.</p>
						{:else if presence.pageKey && presence.admitted}
							<fieldset class="reader-options">
								<legend>Cursor settings</legend>
								<label
									><input
										type="checkbox"
										checked={presence.preferences.cursors}
										on:change={(event) => setPreference('cursors', event.currentTarget.checked)}
									/> Show other cursors</label
								>
								<label
									><input
										type="checkbox"
										checked={presence.preferences.sharing}
										on:change={(event) => setPreference('sharing', event.currentTarget.checked)}
									/> Share my cursor</label
								>
								<p>Shares your pointer, taps and scroll position with readers on this page.</p>
								<label
									><input
										type="checkbox"
										checked={presence.preferences.positions}
										on:change={(event) => setPreference('positions', event.currentTarget.checked)}
									/> Show reading positions</label
								>
								<p>Shows the last shared spot along the edge of the page.</p>
							</fieldset>
							<label class="invite-setting"
								><input type="checkbox" checked={invitesOn} on:change={toggleInvites} /> Show waves and
								chat invitations</label
							>

							{#if presence.connected}
								<p>
									{hereCount} on this page · {Math.max(0, presence.otherCount - hereCount)} elsewhere
								</p>
								{#if presence.pages.length}
									<ul class="reader-pages">
										{#each presence.pages as item (item.key)}
											<li>
												<a
													href={resolve(/** @type {`/${string}`} */ (item.path || '/'))}
													on:click={followReaderPage}>{item.title || item.path}</a
												>
												<span>{item.count} {item.count === 1 ? 'reader' : 'readers'}</span>
												{#if item.readers.length}
													<div class="reader-names">
														{#each item.readers as reader, index (reader.id)}
															{#if index > 0},
															{/if}{#if reader.canFollow}<a
																	href={resolve(/** @type {`/${string}`} */ (item.path || '/'))}
																	class:owner={reader.nick === OWNER_NICK}
																	aria-label={`Find ${reader.nick} on ${item.title || item.path}`}
																	title={`Find ${reader.nick} on this page`}
																	on:click={(event) => followReader(event, reader.id, item.key)}
																	>{reader.nick}</a
																>{:else}<span class:owner={reader.nick === OWNER_NICK}
																	>{reader.nick}</span
																>{/if}
															{#if item.key === presence.pageKey && presence.previewKey}
																<button
																	class="meet-reader"
																	type="button"
																	aria-label={'Wave or say hi to ' + reader.nick}
																	on:click={() => meet(reader.id, item.title || 'this page')}
																	>👋</button
																>
															{/if}
														{/each}
													</div>
												{/if}
											</li>
										{/each}
									</ul>
								{:else}
									<p>No other readers are connected right now.</p>
								{/if}
							{/if}
							<p>
								Your nickname and current public page are visible to other readers. Hide live
								readers to leave the list. Gold marks the site owner. Counts are connected tabs.
							</p>
							<button type="button" class="reader-action" on:click={onPresenceShare}
								>Share this page ✨</button
							>
							<div class="reader-reactions" aria-label="Wave to readers on this page">
								{#each PRESENCE_REACTIONS as reaction (reaction)}
									<button
										type="button"
										disabled={!presence.connected}
										aria-label={`Send ${reaction}`}
										on:click={() => onPresenceReaction(reaction)}>{reaction}</button
									>
								{/each}
							</div>
							<p>Country is approximate and may reflect a VPN.</p>
						{:else}
							<p>Live readers are unavailable on this page.</p>
						{/if}
					</div>
				{:else}
					<div class="chat-content">
						{#if (!presence.hidden && presence.connected && presence.pages.length) || (geometry.width >= 500 && geometry.height >= 350)}
							<!-- The scrollable list needs keyboard access. -->
							<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
							<div
								class="chat-reading"
								class:chat-reading-expanded={readingExpanded}
								role="region"
								aria-label="Readers and their pages"
								tabindex="0"
							>
								{#if geometry.width >= 500 && geometry.height >= 350}
									<div class="chat-reading-heading">
										reading now{!presence.hidden &&
										presence.connected &&
										presence.admitted &&
										!presence.stopped
											? ` · ${presence.otherCount}`
											: ''}
									</div>
								{:else}
									<button
										type="button"
										class="chat-reading-heading"
										aria-expanded={readingExpanded}
										on:click={() => (readingExpanded = !readingExpanded)}
									>
										reading now · {presence.otherCount}
										<span aria-hidden="true">{readingExpanded ? '−' : '+'}</span>
									</button>
								{/if}
								{#if !presence.hidden && presence.connected && presence.pages.length}
									<ul>
										{#each presence.pages as item (item.key)}
											<li>
												<span class="chat-reading-names">
													{#if item.readers.length}
														{#each item.readers.slice(0, 2) as reader, index (reader.id)}
															{#if index > 0},
															{/if}{#if reader.canFollow}<a
																	href={resolve(/** @type {`/${string}`} */ (item.path || '/'))}
																	class:owner={reader.nick === OWNER_NICK}
																	aria-label={`Find ${reader.nick} on ${item.title || item.path}`}
																	title={`Find ${reader.nick} on this page`}
																	on:click={(event) => followReader(event, reader.id, item.key)}
																	>{reader.nick}</a
																>{:else}<span class:owner={reader.nick === OWNER_NICK}
																	>{reader.nick}</span
																>{/if}
														{/each}
														{#if item.count > 2}<button type="button" on:click={toggleReaders}
																>+{item.count - 2} more</button
															>{/if}
													{:else}
														{item.count} {item.count === 1 ? 'reader' : 'readers'}
													{/if}
												</span>
												<span class="chat-reading-arrow" aria-hidden="true"> → </span>
												{#if item.path}
													<a
														href={resolve(/** @type {`/${string}`} */ (item.path))}
														on:click={followReaderPage}>{item.title || item.path}</a
													>
												{:else}
													<span>{item.title || item.key}</span>
												{/if}
											</li>
										{/each}
									</ul>
								{:else}
									<p class="chat-reading-empty">{readerStatus}</p>
								{/if}
							</div>
						{/if}
						<!-- The scrollable log needs keyboard access. -->
						<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
						<div
							class="chat-log"
							role="log"
							aria-label="Recent chat messages"
							aria-live="polite"
							tabindex="0"
							bind:this={log}
							on:scroll={trackLogScroll}
							on:wheel|passive={noteLogUserScroll}
							on:touchmove|passive={noteLogUserScroll}
							on:pointerdown={noteLogUserScroll}
							on:keydown={noteLogKeyScroll}
							use:keepLogPosition
						>
							{#if messages.length === 0}
								<p class="chat-empty">No recent messages. Say hello!</p>
							{:else}
								{#each messages as message (message.id)}
									<div
										class="chat-message"
										title={showTimestamps ? undefined : formatTime(message.createdAt)}
									>
										{#if message.replyTo}
											{@const parent = messages.find((item) => item.id === message.replyTo)}
											<div class="reply-preview">
												{parent
													? '↳ ' + parent.nick + ' · ' + parent.text
													: '↳ Message unavailable'}
											</div>
										{/if}
										<time datetime={new Date(message.createdAt).toISOString()}
											>{showTimestamps
												? formatTime(message.createdAt)
												: age(message.createdAt, now)}</time
										>
										<span class="chat-nick" class:owner={message.owner === true}
											>{#if message.owner === true}<span class="visually-hidden"
													>Site owner
												</span>{/if}&lt;{message.nick}&gt;</span
										>
										<span class="chat-text">{message.text}</span>
										<button
											type="button"
											class="message-action"
											disabled={!!pending}
											on:click={() => {
												replyTo = message.id;
												composer?.focus();
											}}>Reply</button
										>
										{#if ownerToken}
											<button
												type="button"
												class="message-action"
												disabled={!!pending}
												on:click={() => moderate('delete', message)}>Delete</button
											>
											{#if !message.owner}
												<button
													type="button"
													class="message-action"
													disabled={!!pending}
													on:click={() => moderate('mute', message)}>Mute 1h</button
												>
											{/if}
										{/if}
									</div>
								{/each}
							{/if}
						</div>
					</div>
					<form class="chat-form" bind:this={form} on:submit={sendMessage}>
						{#if offerAlerts}
							<div class="alert-offer" role="group" aria-label="Reply notifications">
								<span>Replies while this tab is open?</span>
								<button type="button" on:click={enableAlerts}>Notify me</button>
								<button
									type="button"
									on:click={() => {
										offerAlerts = false;
										composer?.focus({ preventScroll: true });
									}}>No thanks</button
								>
							</div>
						{/if}
						<div class="nick-field">
							<label for="chat-nick">nick</label>
							<input
								id="chat-nick"
								aria-label={ownerToken ? 'Nickname (site owner)' : 'Nickname (unverified)'}
								value={nickDraft}
								on:input={editNick}
								on:blur={commitGuest}
								on:keydown={nickKeydown}
								maxlength={CHAT_NICK_LIMIT}
								readonly={!!ownerToken || !!pending}
								class:owner={!!ownerToken}
								required
								type={privateNick ? 'password' : 'text'}
								autocomplete="off"
								autocapitalize="none"
								spellcheck="false"
							/>
							{#if privateNick}
								<button
									type="button"
									on:click={() => submitChat(null)}
									disabled={!!pending || status !== 'Connected'}>verify</button
								>
							{/if}
							{#if privateNick || ownerToken}
								<button
									type="button"
									on:click={clearIdentity}
									disabled={!!pending}
									aria-label="Clear private nickname">×</button
								>
							{/if}
						</div>
						{#if replyTo}
							<div class="reply-draft">
								<span class="reply-preview"
									>{replyParent
										? 'Reply to ' + replyParent.nick + ' · ' + replyParent.text
										: 'Message unavailable'}</span
								>
								<button type="button" disabled={!!pending} on:click={() => (replyTo = '')}
									>Cancel reply</button
								>
							</div>
						{:else if !draft}
							<div
								use:watchSection={presence.pageKey}
								class="quick-messages"
								role="group"
								aria-label="Quick messages"
							>
								{#each quickMessages as message (message.label)}
									<button
										type="button"
										aria-label={`Use prompt: ${message.text}`}
										title={message.text}
										on:click={() => quickMessage(message.text)}>{message.label}</button
									>
								{/each}
							</div>
						{/if}
						<label class="message-field"
							><span class="visually-hidden">Message</span><textarea
								bind:this={composer}
								bind:value={draft}
								on:keydown={composerKeydown}
								maxlength="500"
								required
								rows="2"
								placeholder="Public chat · Write a message…"
							></textarea></label
						>
						<div class="chat-actions">
							{#if pending || draft.length >= 400}
								<span
									>{pending
										? pending.action
											? 'Updating…'
											: pending.text === null
												? 'Verifying…'
												: 'Sending…'
										: `${draft.length}/500`}</span
								>
							{/if}
							<button
								type="submit"
								disabled={status !== 'Connected' ||
									!!pending ||
									!nickDraft.trim() ||
									!draft.trim() ||
									hasPromptBlank(draft)}>send ↵</button
							>
						</div>
						{#if hasPromptBlank(draft)}<p class="chat-error" role="status">
								Fill in the blanks before sending.
							</p>{/if}
						{#if notice}<span class="chat-notice-text" role="status">{notice}</span>{/if}
						{#if error}<p class="chat-error" role="status">{error}</p>{/if}
						{#if status === 'Offline'}<button
								type="button"
								class="retry"
								on:click={() => {
									reconnectAttempt = 0;
									connect();
								}}>Retry connection</button
							>{/if}
					</form>
				{/if}
			</div>
			<div class="chat-window-footer">
				<button
					type="button"
					class="reader-toggle"
					aria-expanded={showReaders}
					aria-controls="chat-readers"
					bind:this={readerToggle}
					on:click={toggleReaders}
				>
					{#if presence.ownerOnline}<span class="owner-online" title="Verified site owner"
							>swyx online ·
						</span>{/if}
					<span class:reader-online={presence.connected} aria-hidden="true">●</span>
					{showReaders ? '← back to chat' : readerStatus}{showReaders && unread
						? ` · ${unreadLabel}`
						: ''}
				</button>
				<button
					type="button"
					class="chat-resize-handle"
					aria-label="Resize chat window"
					aria-describedby="chat-window-help"
					title="Drag or use arrow keys to resize chat"
					on:pointerdown={(event) => startGesture(event, 'resize')}
					on:pointermove={moveGesture}
					on:pointerup={finishGesture}
					on:pointercancel={finishGesture}
					on:lostpointercapture={finishGesture}
					on:keydown={(event) => geometryKeydown(event, 'resize')}
					><span aria-hidden="true">◢</span></button
				>
			</div>
		</section>
	{/if}
{/if}

<style>
	.invite-setting {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		padding: 0.3rem 0;
		cursor: pointer;
	}
	.meet-reader {
		cursor: pointer;
		min-width: 1.6rem;
		min-height: 1.6rem;
	}
	.alert-offer {
		display: flex;
		flex-wrap: wrap;
		column-gap: 0.6rem;
		align-items: center;
		grid-column: 1/-1;
		font-size: 0.75rem;
		color: var(--chat-muted);
	}
	.alert-offer button,
	.chat-notice-menu button {
		cursor: pointer;
		text-decoration: underline;
		color: #ffd166;
		min-height: 32px;
	}
	.chat-notice-menu {
		max-height: min(17rem, calc(var(--chat-height) - 3.5rem));
		overflow: auto;
	}

	.chat-launcher {
		position: fixed;
		z-index: 61;
		right: max(0.75rem, env(safe-area-inset-right));
		bottom: max(0.75rem, env(safe-area-inset-bottom));
		min-height: 44px;
		border: 1px solid var(--page-border);
		border-radius: 999px;
		background: color-mix(in srgb, var(--page-surface) 94%, transparent);
		color: var(--page-text);
		display: flex;
		box-shadow: 0 8px 24px rgb(15 23 42 / 0.13);
		backdrop-filter: blur(10px);
		font: 600 0.8rem/1.1 var(--font-body);
		cursor: pointer;
	}
	.chat-launcher button {
		padding: 0.5rem 0.85rem;
		min-height: 44px;
		color: inherit;
		font: inherit;
		border-radius: 999px;
		cursor: pointer;
	}
	.chat-launcher button + button {
		border-left: 1px solid var(--page-border);
		border-radius: 0 999px 999px 0;
	}
	.chat-launcher button:hover {
		text-decoration: underline;
	}
	.presence-bar,
	.reply-draft {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-size: 0.75rem;
		gap: 0.25rem;
	}
	.presence-bar {
		background: #192f2a;
		border-bottom: 1px solid #465a4a;
	}
	.presence-bar button {
		padding: 0.5rem 0.7rem;
	}
	.presence-bar button,
	.reply-draft button,
	.message-action,
	.chat-reading-names button {
		cursor: pointer;
		color: #c3eac3;
		text-decoration: underline;
		text-underline-offset: 0.18em;
	}
	.reader-toggle .owner-online {
		color: #ffd166;
	}
	.reader-options {
		margin: 0;
		padding: 0;
		border: 0;
	}
	.reader-options legend {
		font-weight: bold;
	}
	.reader-options label {
		display: flex;
		gap: 0.5rem;
		align-items: center;
		min-height: 36px;
		cursor: pointer;
	}
	.reader-options input {
		accent-color: #ffd166;
	}
	.reader-options p {
		margin: 0 0 0.25rem 1.4rem;
	}
	.reply-preview,
	.chat-reading .chat-reading-names a {
		display: inline-block;
		vertical-align: bottom;
		max-width: 100%;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.reply-preview {
		display: block;
		color: var(--chat-muted);
		font-size: 0.78rem;
	}
	.reply-draft button {
		flex: none;
	}
	.launcher-dot {
		display: inline-block;
		width: 7px;
		height: 7px;
		margin-right: 5px;
		border-radius: 50%;
		background: var(--page-muted);
	}
	.launcher-dot.online {
		background: #16a34a;
		box-shadow: 0 0 0 3px rgb(22 163 74 / 0.14);
	}
	.chat-launcher .unread-badge {
		display: inline-grid;
		place-items: center;
		min-width: 1.3rem;
		min-height: 1.3rem;
		margin-left: 0.25rem;
		border-radius: 999px;
		background: #d54b3d;
		color: #fff;
		font-size: 0.7rem;
	}
	.chat {
		--chat-muted: #b8c3b3;
		position: fixed;
		z-index: 60;
		display: flex;
		flex-direction: column;
		box-sizing: border-box;
		min-width: 0;
		min-height: 0;
		margin: 0;
		overflow: hidden;
		border: 1px solid #546357;
		border-radius: 8px;
		background: #11211c;
		color: #f0f1e9;
		box-shadow: 0 12px 34px rgb(0 0 0 / 0.28);
		font: 400 0.95rem/1.5 var(--font-body);
	}
	.chat:focus {
		outline: none;
	}
	.chat-titlebar {
		position: relative;
		display: flex;
		justify-content: space-between;
		align-items: center;
		padding: 0 0.4rem;
		background: #f1c36d;
		color: #17231c;
	}
	.chat-drag-handle {
		display: flex;
		flex: 1;
		align-items: center;
		gap: 0.5rem;
		min-width: 0;
		min-height: 44px;
		padding: 0.2rem 0.4rem;
		text-align: left;
		touch-action: none;
		cursor: grab;
	}
	.chat-drag-handle:active {
		cursor: grabbing;
	}
	.chat-grip {
		color: #374a38;
		font-size: 1.2rem;
	}
	.chat-title-copy {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0.1rem 0.55rem;
	}
	.chat-name {
		color: #17231c;
		font: 750 1.2rem/1.15 var(--font-body);
	}
	.chat-name span {
		color: #425a39;
	}
	.chat-status {
		margin: 0;
		color: #364c37;
		font: 400 0.75rem/1.2 var(--font-mono);
	}
	.chat-status .online {
		color: #25783f;
	}
	.chat-close,
	.chat-width {
		min-width: 40px;
		min-height: 44px;
		color: #17231c;
		font: 1.5rem/1 var(--font-mono);
		cursor: pointer;
	}
	.chat-titlebar :is(button, summary):focus-visible {
		outline: 2px solid #233b2c;
		outline-offset: -2px;
	}
	.chat-notice {
		flex: none;
		margin: 0;
		padding: 0;
		border: 0;
	}
	.chat-notice summary {
		display: grid;
		place-items: center;
		width: 40px;
		height: 44px;
		color: #17231c;
		font: 1.5rem/1 var(--font-mono);
		cursor: pointer;
		list-style: none;
	}
	.chat-notice summary::-webkit-details-marker {
		display: none;
	}
	.chat-notice-menu {
		position: absolute;
		top: calc(100% + 0.25rem);
		right: 0.4rem;
		z-index: 2;
		width: min(260px, calc(100% - 0.8rem));
		margin: 0;
		padding: 0.75rem;
		border: 1px solid #657869;
		border-radius: 4px;
		background: #182d2a;
		box-shadow: 0 6px 18px rgb(0 0 0 / 0.3);
		color: #f0f1e9;
		font: 0.8rem/1.45 var(--font-body);
	}
	.chat-notice-menu p {
		margin: 0 0 0.6rem;
	}
	.chat-notice-menu label {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		cursor: pointer;
	}
	.chat-stage,
	.chat-content {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-height: 0;
	}
	.chat-rail .chat-content {
		display: grid;
		grid-template-columns: minmax(140px, 30%) minmax(0, 1fr);
	}
	.chat-reading {
		flex: 0 1 auto;
		max-height: 5.5rem;
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 0.35rem 0.8rem;
		border-bottom: 1px solid #465a4a;
		color: #d1d9cd;
		background: #182d2a;
		font: 0.8rem/1.4 var(--font-body);
	}
	.chat-reading-heading {
		width: 100%;
		color: #d2e5cf;
		text-align: left;
		font: 700 0.72rem/1.4 var(--font-mono);
	}
	button.chat-reading-heading {
		cursor: pointer;
	}
	button.chat-reading-heading span {
		float: right;
		color: #f1c36d;
	}
	.chat:not(.chat-rail) .chat-reading:not(.chat-reading-expanded) li:not(:first-child) {
		display: none;
	}
	.chat-rail .chat-reading {
		max-height: none;
		min-height: 0;
		border-right: 1px solid #465a4a;
		border-bottom: 0;
		padding: 0.75rem;
	}
	.chat-rail .chat-reading-heading {
		margin-bottom: 0.65rem;
		text-transform: uppercase;
		letter-spacing: 0.06em;
	}
	.chat-rail .chat-reading li {
		padding: 0.55rem 0;
		border-bottom: 1px solid #465a4a;
	}
	.chat-rail .chat-reading-names {
		display: block;
		font-weight: 700;
	}
	.chat-rail .chat-reading-arrow {
		display: none;
	}
	.chat-reading-empty {
		margin: 0.5rem 0;
		color: var(--chat-muted);
	}
	.chat-reading ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.chat-reading li {
		overflow-wrap: anywhere;
	}
	.chat-reading-names {
		color: #b8e5bb;
	}
	.chat-reading a {
		color: #f0f1e9;
		text-decoration: underline;
		text-underline-offset: 2px;
	}
	.chat-reading .chat-reading-names a {
		color: #b8e5bb;
	}
	.chat-log {
		flex: 1;
		min-height: 0;
		overflow: auto;
		overscroll-behavior: contain;
		padding: 0.7rem 0.8rem;
	}
	.chat-empty {
		margin: 0;
		color: var(--chat-muted);
	}
	.chat-message {
		margin-bottom: 0.35rem;
		overflow-wrap: anywhere;
	}
	.chat-message time,
	.message-action {
		color: var(--chat-muted);
		font: 0.72rem/1.5 var(--font-mono);
		white-space: nowrap;
		margin-right: 0.2rem;
	}
	.message-action {
		padding: 0.2rem;
	}
	.chat-nick {
		margin-right: 0.25rem;
		color: #b8e5bb;
		font: 700 0.8rem/1.4 var(--font-mono);
	}
	.chat-nick.owner,
	.nick-field input.owner,
	.reader-pages .reader-names .owner,
	.chat-reading .chat-reading-names .owner {
		color: #ffd166;
	}
	.chat-text {
		white-space: pre-wrap;
	}
	.chat-form {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		flex: 0 1 auto;
		gap: 0.3rem;
		min-height: 0;
		overflow-y: auto;
		padding: 0.45rem 0.8rem;
		border-top: 1px solid #465a4a;
	}
	.chat-form
		:is(.nick-field, .quick-messages, .chat-error, .retry, .reply-draft, .chat-notice-text) {
		grid-column: 1 / -1;
	}
	.nick-field {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		color: var(--chat-muted);
		font-size: 0.8rem;
	}
	.nick-field button {
		color: #ffd166;
		text-decoration: underline;
		min-height: 32px;
		cursor: pointer;
	}
	.quick-messages {
		display: flex;
		gap: 0.25rem;
	}
	.quick-messages button {
		flex: 1;
		min-width: 0;
		min-height: 36px;
		border: 1px solid #526a57;
		border-radius: 3px;
		background: #283b2e;
		color: #d1e4cf;
		padding: 0.2rem 0.15rem;
		font: 500 0.7rem/1.15 var(--font-mono);
		cursor: pointer;
	}
	.quick-messages button:hover:not(:disabled) {
		background: #3a5340;
	}
	.quick-messages button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.nick-field input,
	textarea {
		min-width: 0;
		width: 100%;
		border: 1px solid #657869;
		border-radius: 3px;
		background: #101b14;
		color: #f0f1e9;
		padding: 0.4rem 0.5rem;
		font: 400 1rem/1.35 var(--font-mono);
	}
	textarea {
		display: block;
		height: 2.75rem;
		resize: none;
		max-height: 8rem;
	}
	textarea::placeholder {
		color: #a7b5a7;
	}
	.chat-actions {
		display: flex;
		flex-direction: column-reverse;
		align-items: center;
		justify-content: center;
		gap: 0;
		color: var(--chat-muted);
		font-size: 0.75rem;
	}
	.chat-actions button,
	.retry {
		min-height: 44px;
		border: 1px solid #edc06d;
		border-radius: 3px;
		background: #f1c36d;
		color: #132017;
		padding: 0.3rem 0.65rem;
		font: 600 0.8rem/1 var(--font-mono);
		cursor: pointer;
	}
	.chat-actions button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.chat-error {
		margin: 0;
		color: #ffc8b9;
		font: 0.8rem/1.4 var(--font-body);
	}
	.retry {
		justify-self: start;
	}
	.chat-window-footer {
		display: flex;
		flex: none;
		align-items: center;
		justify-content: space-between;
		min-height: 36px;
		border-top: 1px solid #465a4a;
		color: var(--chat-muted);
		font-size: 0.68rem;
	}
	.reader-toggle {
		flex: 1;
		min-width: 0;
		min-height: 44px;
		padding: 0.35rem 0.8rem;
		text-align: left;
		color: #d1e4cf;
		cursor: pointer;
		font: 500 0.72rem/1.25 var(--font-mono);
	}
	.reader-toggle span {
		color: var(--chat-muted);
	}
	.reader-toggle .reader-online {
		color: #a5d5aa;
	}
	.chat-readers {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 0.7rem 0.8rem;
		color: #e0eedc;
		font: 400 0.75rem/1.5 var(--font-mono);
	}
	.chat-readers p {
		margin: 0.45rem 0;
		color: var(--chat-muted);
	}
	.chat-readers .readers-heading {
		margin-top: 0;
		color: #e0eedc;
		font-weight: 600;
	}
	.reader-pages {
		margin: 0.6rem 0;
		padding: 0;
		list-style: none;
	}
	.reader-pages li {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		gap: 0.6rem;
		padding: 0.4rem 0;
		border-bottom: 1px solid #465a4a;
	}
	.reader-pages a {
		min-width: 0;
		color: #b8e5bb;
		overflow-wrap: anywhere;
		text-decoration: underline;
	}
	.reader-pages li span {
		flex: none;
		color: var(--chat-muted);
	}
	.reader-names {
		flex-basis: 100%;
		color: #e0eedc;
		overflow-wrap: anywhere;
	}
	.reader-reactions {
		display: flex;
		gap: 0.25rem;
		margin-top: 0.5rem;
	}
	.reader-reactions button {
		flex: 1;
		min-width: 0;
		min-height: 44px;
		border-radius: 4px;
		background: #304539;
		cursor: pointer;
		font-size: 1rem;
	}
	.reader-reactions button:disabled {
		opacity: 0.5;
	}
	.reader-action {
		display: block;
		min-height: 44px;
		color: #b8e5bb;
		cursor: pointer;
		text-align: left;
		font: inherit;
	}
	.chat-resize-handle {
		width: 44px;
		height: 44px;
		color: #b8e5bb;
		font-size: 1rem;
		touch-action: none;
		cursor: nwse-resize;
	}
	.chat-compact .chat-reading {
		max-height: 2.8rem;
		padding: 0.15rem 0.8rem;
	}
	.chat-compact .chat-reading-heading,
	.chat-compact .chat-reading ul,
	.chat-compact .chat-reading li {
		display: inline;
	}
	.chat-compact .chat-reading-heading {
		width: auto;
		margin-right: 0.4rem;
	}
	.chat-compact .chat-reading-heading span {
		float: none;
		margin-left: 0.3rem;
	}
	.chat-compact .chat-reading li:not(:last-child)::after {
		content: ' · ';
	}
	.chat-compact .chat-log {
		min-height: 2rem;
		padding: 0.25rem 0.8rem;
	}
	.chat-compact .chat-message {
		display: block;
		margin: 0;
	}
	.chat-compact .chat-nick {
		margin-right: 0.3rem;
	}
	.chat-compact .chat-form {
		grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto;
		gap: 0.2rem;
		padding: 0.3rem 0.8rem;
	}
	.chat-compact :is(.chat-error, .retry) {
		grid-column: 1 / -1;
	}
	.chat-compact .nick-field {
		grid-column: 1;
		min-width: 0;
	}
	.chat-compact .quick-messages {
		grid-column: 2 / -1;
	}
	.chat-compact .message-field {
		grid-column: 1 / 3;
	}
	.chat-compact .chat-actions {
		grid-column: 3;
		gap: 0.25rem;
	}
	.chat-compact textarea {
		height: 2.4rem;
	}
	.chat-tiny .chat-titlebar {
		padding-block: 0;
	}
	.chat-tiny :is(.chat-drag-handle, .chat-close) {
		min-height: 32px;
	}
	.chat-tiny .chat-notice summary {
		height: 32px;
	}
	.chat-tiny :is(.chat-name, .chat-status) {
		display: inline;
	}
	.chat-tiny .chat-status {
		margin-left: 0.5rem;
	}
	.chat-tiny .chat-reading {
		max-height: 1.3rem;
	}
	.chat-tiny .chat-log {
		min-height: 2rem;
		padding-block: 0;
	}
	.chat-tiny .chat-form {
		gap: 0;
		padding-block: 0;
	}
	.chat-tiny .nick-field input {
		padding-block: 0.1rem;
		font-size: 0.8rem;
		line-height: 1.2;
	}
	.chat-tiny .quick-messages button {
		min-height: 26px;
	}
	.chat-tiny .chat-actions button {
		min-height: 36px;
	}
	.chat-tiny textarea {
		height: 2rem;
	}
	.chat-tiny :is(.chat-window-footer, .reader-toggle) {
		min-height: 32px;
	}
	.chat-tiny .reader-toggle {
		padding-block: 0;
	}
	.chat-tiny .chat-resize-handle {
		width: 36px;
		height: 32px;
	}
	.visually-hidden {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
	}
	.chat :is(button, input, textarea, summary, a):focus-visible {
		outline: 2px solid #d9f8d7;
		outline-offset: 2px;
	}
	.chat-launcher button:focus-visible {
		outline: 2px solid var(--page-accent);
		outline-offset: 2px;
	}
</style>
