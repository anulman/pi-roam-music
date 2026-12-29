import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { MusicSession } from "../../media-session.ts";

const music = host({
	open() {
		const callbacks = new Map();
		const session = {
			metadata: null,
			playbackState: "none",
			setActionHandler(type, fn) {
				if (fn) callbacks.set(type, fn);
				else callbacks.delete(type);
			},
			setPositionState(state) {
				this.position = state;
			},
		};
		Object.defineProperty(globalThis, "navigator", { configurable: true, value: { mediaSession: session } });
		globalThis.MediaMetadata = class {
			constructor(fields) {
				Object.assign(this, fields);
			}
		};
		return {
			session,
			callbacks,
			player: new MusicSession(),
			key: {},
			owned: false,
			foreign: false,
			playing: false,
			seekable: true,
			events: [],
			stale: [],
			other: { title: "Elsewhere" },
		};
	},
	act(s, c) {
		const { session, player, callbacks } = s;
		const remember = () => {
			if (s.owned) s.stale.push(callbacks.get("pause"));
			s.owned = false;
		};
		const update = () => {
			const key = s.key;
			player.update(
				{ key, title: "Fixture", duration: 20, position: 4, playing: s.playing, seekable: s.seekable },
				(name, seconds) => {
					assert(s.key === key && s.owned, "active-occurrence");
					s.events.push([name, seconds]);
				},
			);
			s.owned = !s.foreign && (s.playing || s.owned);
		};
		if (c === "takeover") {
			remember();
			s.foreign = true;
			session.metadata = s.other;
			session.position = { duration: 90 };
			callbacks.clear();
		}
		if (c === "yield" && s.foreign) {
			s.foreign = false;
			session.metadata = null;
			session.position = undefined;
		}
		if (c === "drop" || c === "release") {
			remember();
			if (c === "drop") player.dispose();
			else player.update(undefined, () => {});
		}
		if (c === "play" || c === "pause" || c === "switch") {
			if (c === "switch") {
				remember();
				s.key = {};
			}
			s.playing = c !== "pause";
			update();
		}
		if (c === "seekability") {
			s.seekable = !s.seekable;
			update();
		}
		const before = s.events.length;
		for (const stale of s.stale) stale?.({ action: "pause" });
		assert(s.events.length === before, "stale-rejected");
		if (c === "nexttrack" || c === "pauseButton" || c === "seekto") {
			const name = c === "pauseButton" ? "pause" : c;
			callbacks.get(name)?.({ action: name, seekTime: 45 });
			const accepted = s.owned && (name !== "seekto" || s.seekable);
			assert(s.events.length === before + Number(accepted), "dispatch");
			if (accepted && name === "seekto") assert(s.events.at(-1)[1] === 20, "bounded");
		}
		if (s.foreign) assert(session.metadata === s.other && session.position.duration === 90, "foreign-publisher");
		else {
			assert(!!session.metadata === s.owned, "publication");
			assert(!!session.position === (s.owned && s.playing && s.seekable), "clock");
		}
	},
	observe: (s) => ({ state: s.session.playbackState }),
	close: (s) => s.player.dispose(),
});
export default test({
	id: "media-session",
	hosts: { music },
	maxSteps: 32,
	concurrency: 2,
	choices: () =>
		[
			"play",
			"pause",
			"switch",
			"seekability",
			"takeover",
			"yield",
			"drop",
			"release",
			"nexttrack",
			"pauseButton",
			"seekto",
		].map((c) => choice(c)),
	act(w, c) {
		w.hosts.music.send(c);
	},
	check(w) {
		assert(w.snapshots.music.state === "none", "no-session-policy-write");
	},
});
