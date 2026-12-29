import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { MusicSession } from "../../media-session.ts";
import { Player } from "../../player.ts";

const route = host({
	async open() {
		const handlers = new Map();
		const session = {
			metadata: null,
			playbackState: "paused",
			setActionHandler(k, v) {
				if (v) handlers.set(k, v);
				else handlers.delete(k);
			},
			setPositionState(v) {
				this.position = v;
			},
		};
		Object.defineProperty(globalThis, "navigator", { configurable: true, value: { mediaSession: session } });
		globalThis.MediaMetadata = class {
			constructor(fields) {
				Object.assign(this, fields);
			}
		};
		const player = new Player();
		const data = new Uint8Array(44);
		data.set([102, 76, 97, 67, 128, 0, 0, 34]);
		data.set([11, 184, 0, 0, 0, 43, 242, 0], 18);
		player.connect(
			"person",
			{ name: "test", tracks: [{ id: "id", title: "Synthetic", load: async () => new Blob([data]) }] },
			0,
		);
		player.configureShared("person", true);
		player.receiver.prepare();
		const s = { player, session, handlers, at: 0, paused: false, starts: 0, stops: 0, foreign: false, off: false };
		player.receiver.ready({
			sampleRate: 48000,
			epoch: 0,
			available: true,
			revoke() {},
			async decode() {
				return {
					duration: 60,
					position: () => s.at,
					play(offset) {
						s.starts++;
						s.at = offset;
						return true;
					},
					pause() {
						s.stops++;
					},
					dispose() {},
					quiet() {},
				};
			},
		});
		const music = new MusicSession();
		const sync = () => {
			const key = player.mediaKey;
			music.update(
				key
					? {
							key,
							title: "Synthetic",
							position: player.position,
							duration: player.duration,
							playing: player.phase === "playing",
							seekable: player.seekable,
						}
					: undefined,
				(action) => player.remote(key, action),
			);
		};
		const stop = player.subscribe(sync);
		const off = player.observePosition(() => {
			if (music.owns(player.mediaKey)) sync();
		});
		s.release = () => {
			off();
			stop();
			music.dispose();
		};
		player.execute({ cmd: "append", ids: ["id"] });
		await player.select(0);
		assert(s.starts === 1 && session.position.position === 0, "initial-clock");
		return s;
	},
	act(s, c) {
		if (c === "progress" && !s.paused) s.at += 0.375;
		if (c === "foreign") {
			s.session.metadata = { title: "Other" };
			s.session.position = { position: 35 };
			s.foreign = true;
		}
		if (c === "off") {
			s.release();
			s.off = true;
		}
		if (c === "pause") {
			s.handlers.get("pause")?.({ action: "pause" });
			if (!s.off && !s.foreign) s.paused = true;
		}
		s.player.lifecycle();
		if (s.foreign)
			assert(s.session.metadata.title === "Other" && s.session.position.position === 35, "yield-foreign");
		else if (s.off) assert(!s.session.metadata && !s.session.position, "off-clears");
		else if (s.paused) assert(!s.session.position, "no-advance-paused");
		else assert(s.session.position.position === s.at && s.session.position.duration === 60, "fresh-clock");
		assert(
			s.starts === 1 && s.stops === Number(s.paused) && s.session.playbackState === "paused",
			"no-policy-or-playback-changes",
		);
	},
	observe: (s) => s.starts,
	close: (s) => {
		s.release();
		s.player.disconnect();
	},
});
export default test({
	id: "lock-clock",
	hosts: { route },
	maxSteps: 20,
	choices: () => ["progress", "visibility", "pause", "off", "foreign"].map((v) => choice(v)),
	act(w, c) {
		w.hosts.route.send(c);
	},
});
