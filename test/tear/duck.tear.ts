import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { Player } from "../../player.ts";

const player = host({
	async open() {
		let starts = 0;
		let graph: { state: string; onstatechange?: () => void } | undefined;
		let links = 0;
		globalThis.AudioContext = class {
			constructor() {
				graph = this;
			}
			async resume() {
				this.state = "running";
			}
			state = "running";
			currentTime = 0;
			createGain() {
				return { connect() {}, disconnect() {}, gain: { value: 1, setTargetAtTime() {} } };
			}
			createMediaElementSource() {
				links++;
				return {
					connect() {},
					disconnect() {
						links--;
					},
				};
			}
			async close() {
				this.state = "closed";
			}
		};
		globalThis.Audio = class {
			paused = true;
			async play() {
				starts++;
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
		const p = new Player();
		const speak = (userSpeaking = false, agentSpeaking = false) => p.speech.activity({ userSpeaking, agentSpeaking });
		speak();
		p.connect("x", { name: "fixture", tracks: [{ id: "A", title: "A", load: async () => new Blob(["x"]) }] }, 0);
		p.execute({ cmd: "replace", ids: ["A"] });
		p.toggleSpeech();
		await p.select(0);
		return { p, speak, current: () => graph, starts: () => starts, links: () => links };
	},
	async act({ p, speak, starts, current }, cmd) {
		if (cmd === "pause" || cmd === "talk") p.pause(cmd === "talk");
		else if (cmd === "play") await p.play();
		else if (cmd === "switch" || cmd === "interrupted") {
			const before = starts(),
				phase = p.phase;
			const context = current();
			if (context && context.state !== "closed") {
				context.state = cmd === "switch" ? "suspended" : "interrupted";
				context.onstatechange?.();
				p.lifecycle();
				assert(before === starts(), "no-lifecycle-play");
				if (phase === "paused" || phase === "talking") assert(p.phase === phase, "keep-explicit-pause");
				if (cmd === "interrupted") {
					context.state = "running";
					context.onstatechange?.();
				}
			}
		} else {
			const before = starts(),
				phase = p.phase,
				revision = p.queue.revision;
			if (cmd === "toggle") p.toggleSpeech();
			else speak(cmd === "user" || cmd === "both", cmd === "assistant" || cmd === "both");
			assert(starts() === before && phase === p.phase && revision === p.queue.revision, "speech-only-changes-gain");
			if (p.speech.enabled && cmd !== "quiet" && cmd !== "toggle") assert(p.speech.quiet, "duck-either-voice");
		}
	},
	observe: ({ links }) => ({ links: links() }),
	close: ({ p }) => p.disconnect(),
});
export default test({
	id: "duck",
	hosts: { player },
	maxSteps: 24,
	concurrency: 2,
	choices: () =>
		["pause", "talk", "play", "toggle", "user", "assistant", "both", "quiet", "switch", "interrupted"].map((c) =>
			choice(c),
		),
	act(w, c) {
		w.hosts.player.send(c);
	},
	check(w) {
		assert(w.snapshots.player.links <= 1, "one-audio-route");
	},
});
