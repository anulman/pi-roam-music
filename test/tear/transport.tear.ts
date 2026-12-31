import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { Player } from "../../player.ts";
import { bind } from "../fixture.ts";

const control = host({
	open() {
		const p = new Player();
		const out = bind(p);
		p.connect("owner", { name: "test", tracks: [{ id: "x", title: "synthetic", load: async () => new Blob() }] }, 0);
		p.execute({ cmd: "replace", ids: ["x"] });
		p.play();
		p.pause();
		return { p, out, offered: p.localCue("owner", "a"), fresh: true, playing: false };
	},
	act(s, op) {
		const { p, out } = s;
		switch (op) {
			case "offer":
				s.offered = p.localCue("owner", "a");
				s.fresh = true;
				break;
			case "pause":
				p.pause();
				s.fresh = false;
				s.playing = false;
				break;
			case "play":
				if (!s.playing) {
					p.play();
					s.fresh = false;
					s.playing = true;
				}
				break;
			case "reconnect":
				p.transport(false);
				p.transport(true);
				s.fresh = false;
				break;
			case "replace":
				p.select(0);
				p.pause();
				s.fresh = false;
				s.playing = false;
				break;
			case "change":
				p.execute({ cmd: "append", ids: ["x"] });
				s.fresh = false;
				break;
			default: {
				const expected = s.fresh && (op === "pauseHere" ? s.playing : op === "resume" && !s.playing);
				const ok = p.localAction(
					op === "other" ? "other" : "owner",
					"a",
					s.offered,
					op === "pauseHere" ? "pause" : "resume",
				);
				assert(ok === expected, "only current action applies");
				if (ok) {
					s.playing = !s.playing;
					s.fresh = false;
				}
			}
		}
		assert(out.snapshot().phase === (s.playing ? "playing" : "paused"), "player matches human intent");
	},
	observe: (s) => s.playing,
});
export default test({
	id: "local-transport",
	hosts: { control },
	maxSteps: 25,
	choices: () =>
		["offer", "pause", "play", "reconnect", "replace", "change", "resume", "pauseHere", "other"].map((op) =>
			choice(op),
		),
	act(w, op) {
		w.hosts.control.send(op);
	},
});
