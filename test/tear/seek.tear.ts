import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { Player } from "../../player.ts";

const music = host({
	async open() {
		const p = new Player();
		const bytes = new Uint8Array(44);
		bytes.set([102, 76, 97, 67, 128, 0, 0, 34]);
		bytes.set([11, 184, 0, 0, 0, 0, 187, 128], 18);
		const s = { tail: Promise.resolve(), p, starts: 0, position: 0, wrong: false, token: -1, stale: null, key: null };
		p.connect("x", { name: "synthetic", tracks: [{ id: "A", title: "A", load: async () => new Blob([bytes]) }] }, 0);
		p.configureShared("x", true);
		p.receiver.prepare();
		p.receiver.ready({
			available: true,
			epoch: 0,
			sampleRate: 48000,
			revoke() {},
			async decode() {
				let at = 0,
					playing = false;
				return {
					duration: 1,
					play(t, end) {
						s.wrong ||= playing || t < 0 || t >= 1;
						at = t;
						playing = true;
						s.starts++;
						s.stale = end;
						return true;
					},
					pause() {
						playing = false;
					},
					position() {
						return at;
					},
					quiet() {},
					dispose() {
						playing = false;
					},
				};
			},
		});
		p.execute({ cmd: "append", ids: ["A", "A"] });
		await p.select(0);
		return s;
	},
	act(s, op) {
		s.tail = s.tail.then(async () => {
			const { p } = s;
			const before = s.starts;
			const active = p.phase === "playing";
			const old = p.position;
			const current = p.queue.current;
			if (op === "begin") {
				s.token = p.seekToken;
				s.key = p.mediaKey;
			}
			if (op === "replace") {
				await p.select(1 - current);
				s.position = 0;
				return;
			}
			if (op === "pause") p.pause();
			if (op === "talk") p.pause(true);
			if (op === "resume" && !active) {
				await p.play();
				assert(p.position === s.position, "resumes-at-selected-offset");
				return;
			}
			if (op === "stale" && s.token !== p.seekToken) {
				assert(!p.seek(0.75, s.token), "stale-drag");
				if (s.key !== p.mediaKey) p.remote(s.key, "pause");
				assert(p.position === old && active === (p.phase === "playing"), "old-key");
			}
			if (op === "seek" || op === "end" || op === "zero") {
				const oldEnd = s.stale;
				const target = op === "seek" ? 0.3 : op === "end" ? 1 : 0;
				assert(p.seek(target, p.seekToken), "valid");
				s.position = Math.min(target, 0.99);
				oldEnd?.();
				assert(p.queue.current === current, "stale-end");
				assert(s.starts === before + Number(active), "no-paused-start");
			} else {
				assert(!p.seek(NaN, p.seekToken), "nan");
				assert(s.starts === before, "only-user-start");
			}
			assert(p.position === s.position, "accurate-offset");
		});
		return s.tail;
	},
	observe: (s) => ({ ok: !s.wrong }),
	close: (s) => s.p.disconnect(),
});
export default test({
	id: "seek",
	hosts: { music },
	maxSteps: 24,
	concurrency: 2,
	choices: () =>
		["seek", "zero", "pause", "talk", "resume", "end", "replace", "stale", "begin"].map((choiceValue) =>
			choice(choiceValue),
		),
	act(w, a) {
		w.hosts.music.send(a);
	},
	check(w) {
		assert(w.snapshots.music.ok, "one-source");
	},
});
