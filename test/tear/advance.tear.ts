import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { Player } from "../../player.ts";

const player = host({
	async open() {
		const elements = [];
		let starts = 0;
		globalThis.Audio = class {
			paused = true;
			ended = false;
			constructor() {
				elements.push(this);
			}
			async play() {
				this.ended = false;
				this.paused = false;
				starts++;
				this.onplaying?.();
			}
			pause() {
				this.paused = true;
				this.onpause?.();
			}
			load() {}
			removeAttribute() {}
		};
		const p = new Player();
		const ids = ["A", "B", "C"];
		p.connect(
			"x",
			{ name: "fixture", tracks: ids.map((id) => ({ id, title: id, load: async () => new Blob(["x"]) })) },
			0,
		);
		p.execute({ cmd: "replace", ids });
		await p.select(0);
		return { tail: Promise.resolve(), p, elements, starts: () => starts };
	},
	act(s, cmd) {
		s.tail = s.tail.then(async () => {
			const { p, elements, starts } = s;
			const before = starts(),
				at = p.queue.current,
				active = p.phase === "playing",
				audio = elements[0];
			if (cmd === "end" && active) {
				audio.ended = true;
				audio.paused = true;
				const done = audio.onended;
				audio.onpause();
				done();
				done();
			}
			if (cmd === "switch") p.lifecycle();
			if (cmd === "pause" || cmd === "talk") p.pause(cmd === "talk");
			if (cmd === "play" && !active) await p.play();
			for (let i = 0; i < 10; i++) await Promise.resolve();
			const advance = cmd === "end" && active && at < 2;
			assert(elements.length === 1, "same-authorized-element");
			assert(p.queue.current === at + Number(advance), "one-step-only");
			assert(starts() === before + Number(advance || (cmd === "play" && !active)), "no-implicit-replay");
		});
		return s.tail;
	},
	observe: ({ p }) => ({ phase: p.phase }),
	close: ({ p }) => p.disconnect(),
});
export default test({
	id: "advance",
	hosts: { player },
	maxSteps: 20,
	concurrency: 2,
	choices: () => ["end", "switch", "pause", "talk", "play"].map((c) => choice(c)),
	act(w, c) {
		w.hosts.player.send(c);
	},
	check(w) {
		assert(w.snapshots.player.phase !== "error", "valid");
	},
});
