import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { Player } from "../../player";

const music = host({
	async open() {
		const p = new Player();
		const bytes = new Uint8Array(44);
		bytes.set([102, 76, 97, 67, 128, 0, 0, 34]);
		bytes.set([11, 184, 0, 0, 0, 0, 187, 128], 18);
		const track = { id: "A", title: "A", load: async () => new Blob([bytes]) };
		const s = { p, gainCalls: 0, accept: true, plays: 0, lowered: false, disposed: false, bad: false, ends: [] };
		globalThis.AudioContext = class {
			constructor() {
				s.bad = true;
			}
		};
		globalThis.Audio = class {
			paused = true;
			pause() {}
			load() {}
			removeAttribute() {}
			play() {
				s.bad = true;
			}
		};
		p.connect("x", { name: "demo", tracks: [track] }, 0);
		p.speech.activity({ userSpeaking: false, agentSpeaking: false });
		p.configureDucking("x", true);
		p.configureShared("x", true);
		p.receiver.prepare();
		p.receiver.ready({
			sampleRate: 48000,
			revoke() {},
			async decode() {
				return {
					duration: 1,
					play(_, end) {
						s.ends.push(end);
						s.plays++;
						return true;
					},
					gain(value) {
						s.gainCalls++;
						assert(value === 1 || value === 0.2, "bounded-music-gain");
						if (!s.accept) return false;
						s.lowered = value === 0.2;
						return true;
					},
					quiet(value) {
						assert(!s.accept, "no-double-gain");
						s.lowered = value;
					},
					pause() {},
					position() {
						return 0;
					},
					dispose() {
						s.disposed = true;
					},
				};
			},
		});
		p.execute({ cmd: "append", ids: ["A", "A"] });
		await p.select(0);
		assert(s.gainCalls > 0 && !s.lowered, "normal-mixer-start");
		s.bad ||= s.plays !== 1;
		return s;
	},
	async act(s, a) {
		const p = s.p;
		if (a.op === "decline") s.accept = false;
		if (["user", "agent", "overlap", "gone"].includes(a.op)) {
			const before = p.phase;
			p.speech.activity(
				a.op === "gone" ? undefined : { userSpeaking: a.op !== "agent", agentSpeaking: a.op !== "user" },
			);
			if (p.sharedPlaying) assert(s.lowered === p.speech.enabled, "native-shared-gain");
			assert(before === p.phase, "activity-not-transport");
		}
		if (a.op === "close") p.configureShared("x", false);
		if (a.op === "pause") p.pause();
		if (a.op === "talk") p.pause(true);
		if (a.op === "late-end" && p.phase !== "playing") s.ends[0]();
		if (a.op === "clear") p.execute({ cmd: "clear", revision: p.queue.revision });
		if (a.op === "disable") p.disconnect();
		if (a.op === "resume" && p.queueState().needsTap) p.execute({ cmd: "resume" });
		if (p.queue.current > 0 || s.plays !== 1 || (s.disposed && p.phase === "playing")) s.bad = true;
	},
	observe: (s) => ({ ok: !s.bad }),
	close: (s) => s.p.disconnect(),
});
export default test({
	id: "shared",
	hosts: { music },
	maxSteps: 20,
	concurrency: 2,
	choices: () =>
		[
			"decline",
			"user",
			"agent",
			"overlap",
			"gone",
			"talk",
			"pause",
			"close",
			"late-end",
			"clear",
			"disable",
			"resume",
		].map((op) => choice({ op })),
	act(w, a) {
		w.hosts.music.send(a);
	},
	check(w) {
		assert(w.snapshots.music.ok, "no-stale-shared-play");
	},
});
