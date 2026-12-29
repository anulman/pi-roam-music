import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { Player } from "../../player";
import { identify } from "../../queue-memory";

const music = host({
	async open() {
		const p = new Player();
		let callbacks: { hold(value: boolean): void; interrupt(reason: string): void; end(): void };
		let plays = 0,
			html = 0,
			clock = 17,
			position = 0;
		globalThis.Audio = class {
			paused = true;
			duration = 100;
			get currentTime() {
				return position;
			}
			set currentTime(t) {
				position = t;
			}
			set src(_v) {
				this.onloadedmetadata?.();
			}
			pause() {}
			load() {}
			removeAttribute() {}
			async play() {
				html++;
			}
		};
		const data = new DataView(new ArrayBuffer(42));
		data.setUint32(0, 0x664c6143);
		data.setUint32(4, 34);
		data.setUint32(18, (8000 << 12) | (1 << 9) | (15 << 4));
		data.setUint32(22, 800000);
		const item = { id: "a", title: "fixture", load: async () => new Blob([data.buffer]) };
		identify(item, "a");
		const writes = [];
		p.connect("u", { remembered: true, tracks: [item] }, 0, {
			initial: { items: ["a", "a"], cue: 0, seconds: 17 },
			async write(value) {
				writes.push(value.seconds);
				return true;
			},
		});
		const output = {
			sampleRate: 8000,
			available: true,
			epoch: 0,
			revoke() {},
			async decode() {
				return {
					duration: 100,
					play(at, end, interrupt, hold) {
						assert(at === 17, "resume-at-cue");
						plays++;
						callbacks = { end, interrupt, hold };
						return true;
					},
					quiet() {},
					pause() {},
					dispose() {},
					position() {
						return clock;
					},
				};
			},
		};
		p.configureShared("u", true);
		p.receiver.prepare();
		p.receiver.ready(output);
		await p.play();
		clock = 25;
		callbacks.hold(true);
		clock = 33;
		return {
			p,
			output,
			callbacks,
			writes,
			counts: () => ({ html, plays, position }),
			active: true,
			held: true,
			expected: 25,
		};
	},
	async act(s, op) {
		const { p, output, callbacks } = s;
		if (op === "media-pause" && s.active) {
			globalThis.document = { visibilityState: "hidden" };
			try {
				p.remote(p.mediaKey, "pause");
				assert(p.error === "Paused by system media controls.", "explain-hidden-pause");
				s.active = false;
				s.held = false;
			} finally {
				delete globalThis.document;
			}
		}
		if (op === "media-play") {
			globalThis.document = { visibilityState: "hidden" };
			try {
				p.remote(p.mediaKey, "play");
				p.remote(p.mediaKey, "next");
				p.remote(p.mediaKey, "seek", 7);
			} finally {
				delete globalThis.document;
			}
		}
		if (op === "restore") {
			callbacks.hold(false);
			if (s.active) {
				s.held = false;
				s.expected = 33;
			}
		}
		if (op === "talk" || op === "pause") {
			p.pause(op === "talk");
			s.active = false;
			s.held = false;
		}
		if (op === "revoke") {
			p.receiver.closed(output);
			s.active = false;
			s.held = false;
		}
		if (op === "interrupt") {
			callbacks.interrupt("drift");
			s.active = false;
			s.held = false;
		}
		if (op === "stale" && !s.active) {
			callbacks.hold(true);
			callbacks.hold(false);
			callbacks.end();
		}
		if (op === "late-end" && s.held) {
			callbacks.end();
			s.held = false;
			s.active = false;
		}
		if (op === "show") p.lifecycle();
		for (let i = 0; i < 10; i++) await Promise.resolve();
		const { plays, html, position } = s.counts();
		assert(p.queue.current === 0 && p.queue.entries.length === 2, "same-occurrence");
		assert(plays === 1 && html === 0, "never-replay");
		assert(p.waitingForOutput === s.held, "truthful-hold");
		assert((p.phase === "playing") === s.active, "no-resurrection");
		assert(s.writes.at(-1) === s.expected, "preserve-checkpoint");
		if (position) assert(position === s.expected, "preserve-cue");
	},
	observe: (s) => ({ ok: s.p.phase !== "error" }),
	close: (s) => s.p.disconnect(),
});
export default test({
	id: "return",
	hosts: { music },
	maxSteps: 24,
	concurrency: 2,
	choices: () =>
		["media-pause", "media-play", "restore", "pause", "talk", "revoke", "interrupt", "show", "stale", "late-end"].map(
			(c) => choice(c),
		),
	act(w, c) {
		w.hosts.music.send(c);
	},
	check(w) {
		assert(w.snapshots.music.ok, "valid");
	},
});
