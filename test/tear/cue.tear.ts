import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { Player } from "../../player.ts";

const player = host({
	async open() {
		const p = new Player();
		const page = { visibilityState: "visible" };
		globalThis.document = page;
		globalThis.Audio = class {
			paused = true;
			currentTime = 0;
			pause() {}
			load() {}
			removeAttribute() {}
			play() {
				assert(false, "no-route-change");
			}
		};
		const bytes = new Uint8Array(44);
		bytes.set([102, 76, 97, 67, 128, 0, 0, 34]);
		bytes.set([11, 184, 0, 0, 0, 0, 187, 128], 18);
		const s = { p, page, loads: 0, plays: 0, allowed: true, done: false };
		const track = {
			id: "a",
			title: "a",
			load: async () => {
				s.loads++;
				return new Blob([bytes]);
			},
		};
		p.connect("x", { name: "fixture", tracks: [track] }, 0);
		p.configureShared("x", true);
		p.receiver.prepare();
		const output = {
			epoch: 1,
			sampleRate: 48000,
			get available() {
				return page.visibilityState === "visible" && s.allowed;
			},
			revoke() {},
			async decode() {
				return {
					duration: 1,
					play() {
						s.plays++;
						return true;
					},
					quiet() {},
					pause() {},
					position() {
						return 0;
					},
					dispose() {},
				};
			},
		};
		p.receiver.ready(output);
		p.execute({ cmd: "append", ids: ["a"] });
		page.visibilityState = "hidden";
		p.control({ cmd: "play" });
		await Promise.resolve();
		assert(p.phase === "paused" && s.loads === 1 && p.queueState().needsTap, "hidden-cue");
		return s;
	},
	async act(s, op) {
		if (s.done) return;
		const { p, page } = s;
		if (op === "show" || op === "hide") {
			page.visibilityState = op === "show" ? "visible" : "hidden";
			p.lifecycle();
		}
		if (op === "off") {
			p.configureShared("x", false);
			s.allowed = false;
		}
		if (op === "pause") p.control({ cmd: "pause" });
		if (op === "play" || op === "resume" || op === "start") {
			if (op === "start" && page.visibilityState === "hidden") return;
			p.control(op === "start" ? { cmd: "start", revision: p.queue.revision } : { cmd: op });
			s.done = page.visibilityState === "visible";
		}
		for (let i = 0; i < 12; i++) await Promise.resolve();
		assert(s.loads === 1, "reuse-cued-bytes");
		assert(s.plays === Number(s.done && s.allowed), "only-new-visible-intent");
	},
	observe: (s) => s.p.queue.current,
	close: (s) => {
		s.p.disconnect();
		Reflect.deleteProperty(globalThis, "document");
	},
});
export default test({
	id: "cue",
	hosts: { player },
	maxSteps: 10,
	concurrency: 2,
	choices: () => ["hide", "show", "pause", "off", "play", "resume", "start"].map((op) => choice(op)),
	act(w, op) {
		w.hosts.player.send(op);
	},
	check(w) {
		assert(w.snapshots.player === 0, "preserve-cue");
	},
});
