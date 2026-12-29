import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { Player } from "../../player";

const player = host({
	async open() {
		const p = new Player();
		const sounds = [];
		globalThis.Audio = class {
			paused = true;
			constructor() {
				sounds.push(this);
			}
			async play() {
				this.paused = false;
				this.onplaying?.();
			}
			pause() {
				this.paused = true;
				this.onpause?.();
			}
			removeAttribute() {}
			load() {}
		};
		p.connect(
			"x",
			{ name: "fixture", tracks: ["A", "B"].map((id) => ({ id, title: id, load: async () => new Blob(["x"]) })) },
			0,
		);
		p.execute({ cmd: "replace", ids: ["A", "B"] });
		await p.select(0);
		return { p, sounds, before: p.queue.revision, paused: false, stale: false };
	},
	async act(s, a) {
		if (a.op === "pause" && s.p.phase === "playing") {
			s.before = s.p.queue.revision;
			s.p.pause();
			s.paused = true;
		}
		if (a.op === "native-pause" && s.p.phase === "playing") {
			s.before = s.p.queue.revision;
			s.sounds.at(-1).pause();
			s.paused = true;
		}
		if (a.op === "late-start" && s.paused) {
			s.stale = s.p.execute({ cmd: "start", revision: s.before, position: 1 }).error !== "stale";
		}
	},
	observe: (s) => ({ unexpected: s.stale }),
	close: (s) => s.p.disconnect(),
});
export default test({
	id: "pause",
	hosts: { player },
	maxSteps: 10,
	concurrency: 2,
	choices: () => ["pause", "native-pause", "late-start"].map((op) => choice({ op })),
	act(w, a) {
		w.hosts.player.send(a);
	},
	check(w) {
		assert(!w.snapshots.player.unexpected, "respect-pause");
	},
});
