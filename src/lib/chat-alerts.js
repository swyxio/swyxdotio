// Keep IDs in this tab only. Permission is requested only by a button click.
const preference = 'swyx:chat:reply-alerts:v1';
export function replyAlerts() {
	const sent = new Set();
	let choice = '';
	/** @type {Notification | undefined} */
	let active;
	/** @param {string} value */
	function remember(value) {
		choice = value;
		try {
			localStorage.setItem(preference, value);
		} catch {
			/* Session only. */
		}
	}
	function available() {
		return (
			window.isSecureContext &&
			typeof window.Notification === 'function' &&
			Notification.permission !== 'denied'
		);
	}
	return {
		load() {
			try {
				choice = localStorage.getItem(preference) || '';
			} catch {
				/* Session only. */
			}
			return available() && choice === 'on' && Notification.permission === 'granted';
		},
		available,
		/** @param {string} id */
		acknowledge(id) {
			sent.add(id);
			const first = sent.values().next().value;
			if (first && sent.size > 150) sent.delete(first);
			if (choice || !available()) return false;
			remember('off');
			return true;
		},
		get watching() {
			return sent.size > 0;
		},
		async enable() {
			remember('off');
			try {
				if (!available()) return false;
				const permission =
					Notification.permission === 'granted'
						? 'granted'
						: await Notification.requestPermission();
				if (permission !== 'granted') return false;
				remember('on');
				return true;
			} catch {
				return false;
			}
		},
		disable() {
			remember('off');
			active?.close();
		},
		/** @param {string} parent @param {()=>void} open */
		notify(parent, open) {
			if (!sent.has(parent) || !available() || Notification.permission !== 'granted') return;
			try {
				active?.close();
				const alert = new Notification('Someone replied on swyx.io', {
					body: 'Open public chat to read the reply.',
					tag: 'swyx-reply'
				});
				active = alert;
				alert.onclick = () => {
					alert.close();
					window.focus();
					open();
				};
			} catch {
				/* Some mobile browsers require push. The unread badge still works. */
			}
		},
		close() {
			active?.close();
		}
	};
}
