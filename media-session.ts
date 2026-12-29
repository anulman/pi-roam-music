import { diag } from "./diagnostics.ts";

type Snapshot = {
	key: object;
	title: string;
	filename?: string;
	artist?: string;
	album?: string;
	position: number;
	duration: number;
	playing: boolean;
	seekable: boolean;
};
type Action = (
	name: "play" | "pause" | "previous" | "next" | "seek" | "stop" | "forward" | "backward",
	seconds?: number,
) => void;
type Claim = {
	view: typeof globalThis;
	session: MediaSession;
	metadata: MediaMetadata;
	handlers: Map<MediaSessionAction, MediaSessionActionHandler>;
	snapshot: Snapshot;
	action: Action;
	positioned: boolean;
};

function label(value = "") {
	const text = value
		.replace(/[\p{Cc}\p{Cf}]/gu, " ")
		.replace(/\s+/gu, " ")
		.trim();
	if (/(?:[a-z]+:\/\/|^(?:blob:|data:|file:|\/|~\/|[a-z]:\\)|\\\\)/i.test(text)) return "";
	return Array.from(text).slice(0, 160).join("");
}

// The page shares one session. Handler ownership isn't readable, so yield on metadata replacement.
function owns({ view, session, metadata }: Claim) {
	try {
		return view.navigator?.mediaSession === session && session.metadata === metadata;
	} catch {
		return false;
	}
}
function canSeek(s: Snapshot) {
	return s.seekable && Number.isFinite(s.duration) && s.duration > 0 && Number.isFinite(s.position);
}
export class MusicSession {
	#claim?: Claim;
	owns(key: object | undefined) {
		const claim = this.#claim;
		return !!claim && claim.snapshot.key === key && owns(claim);
	}
	update(snapshot: Snapshot | undefined, action: Action, view: typeof globalThis = globalThis) {
		let claim = this.#claim;
		if (claim && (!snapshot || claim.view !== view || claim.snapshot.key !== snapshot.key || !owns(claim))) {
			this.dispose();
			claim = undefined;
		}
		if (!snapshot) return;
		if (!claim) {
			if (!snapshot.playing) return;
			try {
				const session = view.navigator?.mediaSession;
				// WebKit changes playbackState even for a brief HTML media preparation.
				if (!session || session.metadata) return;
				const metadata = new view.MediaMetadata({
					title: label(snapshot.title) || label(snapshot.filename) || "Music",
					artist: label(snapshot.artist),
					album: label(snapshot.album),
				});
				session.metadata = metadata;
				if (session.metadata !== metadata) return;
				claim = { view, session, metadata, snapshot, action, handlers: new Map(), positioned: false };
				this.#claim = claim;
				diag(view === globalThis ? "music.controls.claim.top" : "music.controls.claim.child");
			} catch {
				return;
			}
			this.#bind(claim, "play", "play");
			this.#bind(claim, "pause", "pause");
			this.#bind(claim, "stop", "stop");
			this.#bind(claim, "previoustrack", "previous");
			this.#bind(claim, "nexttrack", "next");
		} else {
			claim.action = action;
			claim.snapshot = snapshot;
		}
		const seekable = canSeek(snapshot);
		for (const [type, name] of [
			["seekto", "seek"],
			["seekforward", "forward"],
			["seekbackward", "backward"],
		] as const) {
			if (seekable && !claim.handlers.has(type)) this.#bind(claim, type, name);
			if (!seekable && claim.handlers.has(type)) this.#unbind(claim, type);
		}
		try {
			if (seekable && snapshot.playing) {
				const { duration, position } = snapshot;
				claim.session.setPositionState({
					duration,
					position: Math.max(0, Math.min(duration, position)),
					playbackRate: 1,
				});
				claim.positioned = true;
			} else if (claim.positioned) {
				claim.session.setPositionState();
				claim.positioned = false;
			}
		} catch {}
	}
	#bind(claim: Claim, type: MediaSessionAction, name: Parameters<Action>[0]) {
		const handler: MediaSessionActionHandler = (details) => {
			diag(`music.controls.${name}`);
			const current = this.#claim;
			if (!current || current.handlers.get(type) !== handler || !owns(current)) {
				diag("music.controls.stale");
				return;
			}
			const { snapshot, action } = current;
			if (name === "seek") {
				const time = details?.seekTime;
				if (!canSeek(snapshot) || typeof time !== "number" || !Number.isFinite(time)) return;
				action(name, Math.min(snapshot.duration, Math.max(0, time)));
			} else if (name === "forward" || name === "backward") {
				const amount = details?.seekOffset ?? 10;
				if (canSeek(snapshot) && Number.isFinite(amount) && amount > 0) action(name, amount);
			} else if (name !== "play" || !snapshot.playing) action(name);
		};
		try {
			claim.session.setActionHandler(type, handler);
			claim.handlers.set(type, handler);
		} catch {}
	}
	#unbind(claim: Claim, type: MediaSessionAction) {
		try {
			claim.session.setActionHandler(type, null);
			claim.handlers.delete(type);
		} catch {}
	}
	dispose() {
		const claim = this.#claim;
		this.#claim = undefined;
		if (!claim || !owns(claim)) return;
		diag("music.controls.release");
		for (const type of claim.handlers.keys()) this.#unbind(claim, type);
		if (claim.positioned) {
			try {
				claim.session.setPositionState();
			} catch {}
		}
		try {
			claim.session.metadata = null;
		} catch {}
	}
}
