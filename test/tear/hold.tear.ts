import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { Player } from "../../player.ts";

const player = host({
	async open() {
		const session = { type: "play-and-record" };
		const doc = { visibilityState: "visible" };
		Object.defineProperty(globalThis, "document", { configurable: true, value: doc });
		Object.defineProperty(globalThis, "navigator", { configurable: true, value: { audioSession: session } });
		let plays = 0,
			resumes = 0;
		const context = {
			state: "running",
			currentTime: 0,
			createGain: () => ({ connect() {}, disconnect() {}, gain: { value: 1, setTargetAtTime() {} } }),
			createMediaElementSource: () => ({ connect() {}, disconnect() {} }),
			async close() {},
			async resume() {
				resumes++;
			},
		};
		const element = {
			paused: true,
			currentTime: 10,
			ended: false,
			async play() {
				plays++;
				this.paused = false;
				this.onplaying?.();
			},
			pause() {
				this.paused = true;
				this.onpause?.();
			},
			removeAttribute() {},
			load() {},
		};
		let graph: typeof context;
		let media: typeof element;
		globalThis.AudioContext = class {
			constructor() {
				graph = Object.assign(this, context);
			}
		};
		globalThis.Audio = class {
			constructor() {
				media = Object.assign(this, element);
			}
		};
		const p = new Player();
		p.speech.activity({ userSpeaking: false, agentSpeaking: false });
		p.connect(
			"x",
			{ name: "fixture", tracks: ["A", "B"].map((id) => ({ id, title: id, load: async () => new Blob(["stub"]) })) },
			0,
		);
		p.execute({ cmd: "replace", ids: ["A", "B"] });
		p.configureDucking("x", true);
		await p.select(0);
		return { p, graph, media, doc, session, plays: () => plays, resumes: () => resumes, held: false, stopped: false };
	},
	async act(s, cmd) {
		const { p, graph, media } = s;
		if (cmd === "interrupt" || cmd === "return") {
			graph.state = cmd === "interrupt" ? "interrupted" : "running";
			graph.onstatechange?.();
			s.held = !s.stopped && cmd === "interrupt";
		} else if (cmd === "switch" || cmd === "release") {
			s.session.type = "play-and-record";
			s.doc.visibilityState = "hidden";
			p.lifecycle();
			await Promise.resolve();
			graph.state = "suspended";
			graph.onstatechange?.();
			s.held = !s.stopped;
			if (cmd === "release") s.session.type = "auto";
			s.doc.visibilityState = "visible";
			p.lifecycle();
			await Promise.resolve();
		} else if (cmd === "show") p.lifecycle();
		else if (cmd === "native" || cmd === "pause" || cmd === "talk") {
			if (cmd === "native") media.pause();
			else p.pause(cmd === "talk");
			s.stopped = true;
			s.held = false;
		} else if (cmd === "endRace") {
			graph.state = "interrupted";
			media.ended = true;
			media.pause();
			media.onended?.();
			graph.onstatechange?.();
			s.stopped = true;
			s.held = false;
		} else if (s.held && cmd === "drift") {
			media.currentTime += 1;
			media.ontimeupdate?.();
			s.stopped = true;
			s.held = false;
		}
		assert(s.plays() === 1 && s.resumes() === 0, "never-force-recovery");
		assert(p.queue.current === 0, "no-advance-while-interrupted");
		assert(s.stopped === media.paused, "preserve-transport");
		assert(!!p.queueState().waitingForOutput === s.held, "honest-hold");
	},
	observe: (s) => ({ plays: s.plays() }),
	close: (s) => s.p.disconnect(),
});
export default test({
	id: "hold",
	hosts: { player },
	maxSteps: 24,
	concurrency: 2,
	choices: () =>
		[
			"interrupt",
			"return",
			"interrupt",
			"show",
			"native",
			"talk",
			"pause",
			"endRace",
			"drift",
			"switch",
			"release",
		].map((cmd, i) => choice({ cmd, i })),
	act(w, c) {
		w.hosts.player.send(c.cmd);
	},
	check(w) {
		assert(w.snapshots.player.plays === 1, "no-replay");
	},
});
