import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { Player } from "../../player.ts";

const player = host({
	open() {
		const p = new Player();
		let attempts = 0;
		let deny = false;
		const page = { visibilityState: "hidden" };
		globalThis.document = page;
		globalThis.Audio = class {
			paused = true;
			async play() {
				attempts++;
				if (deny) throw new DOMException("tap", "NotAllowedError");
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
		const reset = () => {
			p.disconnect();
			p.connect(
				"owner",
				{
					name: "sample",
					tracks: ["A", "B"].map((id) => ({ id, title: id, load: async () => new Blob(["file"]) })),
				},
				p.generation,
			);
			p.execute({ cmd: "replace", ids: ["A", "B"] });
		};
		reset();
		return {
			p,
			reset,
			page,
			attempts: () => attempts,
			block: (v) => {
				deny = v;
			},
			warm: false,
			locked: false,
			tail: Promise.resolve(),
		};
	},
	act(s, cmd) {
		s.tail = s.tail.then(async () => {
			const { p, page } = s;
			const before = s.attempts();
			const cue = p.queue.current;
			let expected = 0;
			if (cmd === "reload") {
				s.reset();
				s.warm = false;
				s.locked = false;
			} else if (cmd === "show" || cmd === "hide") {
				page.visibilityState = cmd === "show" ? "visible" : "hidden";
				p.lifecycle();
			} else if (cmd === "pause") p.pause();
			else if (cmd === "tap" && cue >= 0 && page.visibilityState === "visible" && p.phase === "paused") {
				s.block(false);
				await p.play();
				expected = 1;
				s.warm = true;
				s.locked = false;
				assert(p.queue.current === cue, "tap-does-not-skip");
			} else if (cmd === "rebuild" || cmd === "start" || cmd === "denied") {
				if (cmd === "rebuild") p.control({ cmd: "replace", ids: ["B", "A"] });
				s.block(cmd === "denied");
				const blocked = s.locked || (!s.warm && page.visibilityState === "hidden");
				const result = JSON.parse(p.control({ cmd: "start", position: 1, revision: p.queue.revision }));
				if (blocked) assert(result.needsTap === true, "report-needs-tap");
				expected = blocked ? 0 : 1;
				s.locked ||= !blocked && cmd === "denied";
				if (!blocked && !s.locked) s.warm = true;
			}
			for (let i = 0; i < 10; i++) await Promise.resolve();
			assert(s.attempts() === before + expected, "no-retry-after-block");
			if (s.locked) assert(p.phase === "paused" && p.queue.current === 1, "locked-cue-preserved");
		});
		return s.tail;
	},
	observe: ({ p }) => ({ phase: p.phase }),
	close: ({ p }) => {
		p.disconnect();
		Reflect.deleteProperty(globalThis, "document");
	},
});
export default test({
	id: "activation",
	hosts: { player },
	maxSteps: 24,
	concurrency: 2,
	choices: () => ["hide", "show", "start", "tap", "pause", "denied", "reload", "rebuild"].map((c) => choice(c)),
	act(w, c) {
		w.hosts.player.send(c);
	},
	check(w) {
		assert(w.snapshots.player.phase !== "error", "valid");
	},
});
