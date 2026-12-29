import { assert, choice, expect, host, test } from "@anomaly/tear/mbt";
import { Player } from "../../player";

const tracks = ["A", "B", "C"].map((id, i) => ({
	id,
	title: id,
	type: i === 1 ? "mp3" : "flac",
	track: 3 - i,
	load: async () => new Blob(["bytes"]),
}));
const player = host({
	open() {
		const p = new Player();
		const sounds = [];
		globalThis.Audio = class {
			paused = true;
			constructor() {
				sounds.push(this);
			}
			play() {
				this.paused = false;
				this.onplaying?.();
				return Promise.resolve();
			}
			pause() {
				this.paused = true;
				this.onpause?.();
			}
			removeAttribute() {}
			load() {}
		};
		p.connect("x", { name: "fixture", tracks }, 0);
		p.execute({ cmd: "replace", ids: ["C", "A"] });
		return { p, sounds };
	},
	async act({ p, sounds }, { op }) {
		const revision = p.queue.revision;
		const a = sounds.at(-1);
		switch (op) {
			case "reload":
				p.disconnect();
				p.connect("x", { name: "fixture", tracks }, p.generation);
				break;
			case "search":
				expect(
					p.execute({ cmd: "search", search: { type: "flac" } }).entries.map((row) => row.id),
					"filter-order",
				).toEqual(["C", "A"]);
				break;
			case "end":
				if (p.phase === "playing") {
					a.paused = true;
					a.onpause?.();
					a.onended?.();
				}
				break;
			case "lock":
				if (p.phase === "playing") a.pause();
				break;
			case "fail":
				a?.onerror?.();
				break;
			default:
				p.execute({ cmd: op, revision, ids: ["A", "C"], position: 0, to: 1 });
		}
		await Promise.resolve();
		await Promise.resolve();
	},
	observe({ p, sounds }) {
		return {
			count: sounds.filter((a) => !a.paused).length,
			phase: p.phase,
			cue: p.queue.current,
			n: p.queue.entries.length,
		};
	},
	close({ p }) {
		p.disconnect();
	},
});
export default test({
	id: "use",
	hosts: { player },
	maxSteps: 48,
	concurrency: 2,
	choices: () =>
		[
			"play",
			"play",
			"pause",
			"talk",
			"resume",
			"previous",
			"next",
			"replace",
			"move",
			"remove",
			"append",
			"insertNext",
			"lock",
			"end",
			"fail",
			"clear",
			"reload",
			"search",
		].map((op) => choice({ op })),
	act(w, a) {
		w.hosts.player.send(a);
	},
	check(w) {
		const s = w.snapshots.player;
		expect(s.count, "no-background-sound").toEqual(Number(s.phase === "playing"));
		assert(s.cue < s.n && s.cue >= -1, "cue-valid");
		assert(s.phase === "idle" || s.cue >= 0, "active-track-selected");
		w.collect(s.phase);
	},
});
