import assert from "node:assert/strict";
import test from "node:test";
import { Player } from "../player.ts";

class AudioStub {
	static all: AudioStub[] = [];
	paused = true;
	ended = false;
	currentTime = 4;
	ontimeupdate?: () => void;
	onended?: () => void;
	volume = 0.6;
	plays = 0;
	onpause?: () => void;
	onplaying?: () => void;
	constructor() {
		AudioStub.all.push(this);
	}
	async play() {
		this.plays++;
		this.paused = false;
		this.onplaying?.();
	}
	pause() {
		this.paused = true;
		this.onpause?.();
	}
	removeAttribute() {}
	load() {}
}
class Graph {
	static all: Graph[] = [];
	state = "running";
	currentTime = 0;
	changes: number[] = [];
	links = 0;
	unlinks = 0;
	onstatechange?: () => void;
	constructor() {
		Graph.all.push(this);
	}
	createGain() {
		return {
			connect() {},
			disconnect() {},
			gain: { value: 1, setTargetAtTime: (v: number) => this.changes.push(v) },
		};
	}
	createMediaElementSource() {
		this.links++;
		return { connect() {}, disconnect: () => this.unlinks++ };
	}
	async close() {
		this.state = "closed";
	}
	async resume() {
		this.state = "running";
	}
}
Object.defineProperty(globalThis, "Audio", { value: AudioStub });
Object.defineProperty(globalThis, "AudioContext", { value: Graph });
function setup() {
	const p = new Player();
	const speak = (userSpeaking = false, agentSpeaking = false) => p.speech.activity({ userSpeaking, agentSpeaking });
	speak();
	p.connect(
		"owner",
		{ name: "fixture", tracks: ["A", "B"].map((id) => ({ id, title: id, load: async () => new Blob(["sample"]) })) },
		p.generation,
	);
	p.execute({ cmd: "replace", ids: ["A", "B"] });
	return { p, speak };
}

test("speech changes only gain, overlap and a short gap never restore, steady native state holds until registry disappears", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { p, speak } = setup();
	p.toggleSpeech();
	const graph = Graph.all.at(-1)!;
	await p.select(0);
	const audio = AudioStub.all.at(-1)!;
	speak(true);
	speak(true, true);
	speak(false, true);
	t.mock.timers.tick(800);
	speak();
	t.mock.timers.tick(310);
	speak(true);
	assert.deepEqual(graph.changes, [0.2]);
	speak();
	t.mock.timers.tick(351);
	assert.deepEqual(graph.changes, [0.2, 1]);
	speak(false, true);
	t.mock.timers.tick(3501);
	assert.equal(p.speech.quiet, true);
	p.speech.activity(undefined);
	assert.equal(p.speech.quiet, false);
	assert.equal(graph.links, 1);
	assert.equal(graph.unlinks, 0);
	assert.equal(audio.volume, 0.6);
	assert.equal(audio.plays, 1);
	assert.equal(p.phase, "playing");
	p.disconnect();
	assert.equal(graph.state, "closed");
	assert.equal(graph.unlinks, 1);
	speak(true);
	assert.equal(p.speech.quiet, false);
});

test("manual pause, Talk, interruptions and opt-out never play or reroute a sounding track", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { p, speak } = setup();
	p.speech.activity(undefined);
	p.toggleSpeech();
	speak();
	assert.equal(p.speech.enabled, false);
	await p.select(0);
	p.toggleSpeech();
	assert.equal(p.speech.enabled, false);
	p.pause();
	p.toggleSpeech();
	const graph = Graph.all.at(-1)!;
	speak(true);
	await p.play();
	p.pause(true);
	speak();
	t.mock.timers.tick(400);
	assert.equal(p.phase, "talking");
	await p.play();
	graph.state = "interrupted";
	graph.onstatechange?.();
	assert.equal(p.queueState().waitingForOutput, true);
	p.pause();
	assert.equal(p.phase, "paused");
	graph.state = "running";
	graph.onstatechange?.();
	speak(false, true);
	speak();
	t.mock.timers.tick(500);
	assert.equal(p.phase, "paused");
	await p.play();
	const audio = AudioStub.all.at(-1)!;
	const count = audio.plays;
	speak(true);
	p.toggleSpeech();
	assert.equal(graph.changes.at(-1), 1);
	assert.equal(graph.unlinks, 0);
	assert.equal(audio.plays, count);
	assert.equal(p.phase, "playing");
	await p.select(1);
	assert.equal(graph.unlinks, 1);
	assert.equal(graph.state, "closed");
	p.disconnect();
});

test("voice during loading does not initiate, cancel, or resume transport; manual Talk still cancels", async () => {
	const { p, speak } = setup();
	p.toggleSpeech();
	const before = AudioStub.all.length;
	const loading = p.select(0);
	speak(true);
	assert.equal(p.phase, "loading");
	await loading;
	assert.equal(p.phase, "playing");
	assert.equal(p.speech.quiet, true);
	const next = p.select(1);
	p.execute({ cmd: "talk" });
	speak();
	await next;
	assert.equal(p.phase, "talking");
	assert.equal(AudioStub.all.length, before + 1);
	p.disconnect();
});

test("app switch wakes only the existing suspended route, never replays media or overrides a native pause", async (t) => {
	const doc = { visibilityState: "visible" };
	Object.defineProperty(globalThis, "document", { value: doc, configurable: true });
	t.after(() => {
		Reflect.deleteProperty(globalThis, "document");
	});
	const { p } = setup();
	p.toggleSpeech();
	await p.select(0);
	const audio = AudioStub.all.at(-1)!;
	const graph = Graph.all.at(-1)!;
	let resumes = 0;
	graph.resume = async () => {
		resumes++;
		graph.state = "running";
	};
	doc.visibilityState = "hidden";
	p.lifecycle();
	graph.state = "suspended";
	graph.onstatechange?.();
	doc.visibilityState = "visible";
	p.lifecycle();
	p.lifecycle();
	await new Promise((r) => setImmediate(r));
	assert.equal(p.phase, "playing");
	assert.equal(graph.links, 1);
	assert.equal(resumes, 1);
	assert.equal(audio.plays, 1);
	Object.assign(audio, { ended: false });
	audio.pause();
	graph.state = "suspended";
	p.lifecycle();
	await Promise.resolve();
	assert.equal(p.phase, "paused");
	assert.equal(audio.plays, 1);
	assert.equal(resumes, 1);
	p.disconnect();
});

test("call interruptions, denied wake and Talk during a pending wake require a gesture and never resume", async (t) => {
	const doc = { visibilityState: "visible" };
	Object.defineProperty(globalThis, "document", { value: doc, configurable: true });
	t.after(() => {
		Reflect.deleteProperty(globalThis, "document");
	});
	for (const action of ["interrupted", "denied", "talk", "disconnect"]) {
		const { p } = setup();
		p.toggleSpeech();
		await p.select(0);
		const graph = Graph.all.at(-1)!;
		const audio = AudioStub.all.at(-1)!;
		let attempts = 0;
		const gate = Promise.withResolvers<void>();
		graph.resume = async () => {
			attempts++;
			await gate.promise;
		};
		doc.visibilityState = "hidden";
		p.lifecycle();
		graph.state = action === "interrupted" ? "interrupted" : "suspended";
		graph.onstatechange?.();
		doc.visibilityState = "visible";
		p.lifecycle();
		await Promise.resolve();
		if (action === "talk") p.pause(true);
		if (action === "disconnect") p.disconnect();
		if (action === "interrupted") {
			audio.pause();
			gate.resolve();
		} else gate.reject(new DOMException("denied", "NotAllowedError"));
		await new Promise((r) => setImmediate(r));
		assert.equal(attempts, action === "interrupted" ? 0 : 1);
		assert.equal(audio.plays, 1);
		assert.equal(p.phase, action === "talk" ? "talking" : action === "disconnect" ? "idle" : "paused");
		p.disconnect();
	}
});

test("cold hidden start waits for a foreground tap, then a rebuilt queue reuses only that authorized element", async (t) => {
	const doc = { visibilityState: "hidden" };
	Object.defineProperty(globalThis, "document", { value: doc, configurable: true });
	t.after(() => Reflect.deleteProperty(globalThis, "document"));
	const { p } = setup();
	const initial = Graph.all.length;
	p.configureDucking("owner", true);
	assert.equal(Graph.all.length, initial);
	const result = JSON.parse(p.control({ cmd: "start", position: 1, revision: p.queue.revision }));
	assert.equal(result.needsTap, true);
	await new Promise((r) => setImmediate(r));
	const audio = AudioStub.all.at(-1)!;
	assert.equal(audio.plays, 0);
	assert.equal(Graph.all.length, initial);
	assert.equal(p.phase, "paused");
	assert.equal(p.queue.current, 1);
	assert.match(p.error, /Return to Pi/);
	doc.visibilityState = "visible";
	p.lifecycle();
	await Promise.resolve();
	assert.equal(audio.plays, 0);
	assert.equal(Graph.all.length, initial);
	await p.play();
	assert.equal(audio.plays, 1);
	assert.equal(Graph.all.length, initial + 1);
	assert.equal(p.phase, "playing");
	doc.visibilityState = "hidden";
	p.control({ cmd: "replace", ids: ["B", "A"] });
	p.control({ cmd: "start", position: 1, revision: p.queue.revision });
	await new Promise((r) => setImmediate(r));
	assert.equal(AudioStub.all.at(-1), audio);
	assert.equal(audio.plays, 2);
	assert.equal(Graph.all.at(-1)?.links, 1);
	assert.equal(p.track?.id, "A");
	p.disconnect();
});

test("blocked warm element does not retry on agent or lifecycle; gesture calls resume and play in same turn", async () => {
	const { p } = setup();
	p.configureDucking("owner", true);
	await p.select(0);
	const graph = Graph.all.at(-1)!;
	const audio = AudioStub.all.at(-1)!;
	const play = audio.play.bind(audio);
	let attempts = 0;
	audio.play = async () => {
		attempts++;
		throw new DOMException("private", "NotAllowedError");
	};
	await p.select(1);
	assert.equal(p.phase, "paused");
	assert.match(p.error, /Browser blocked playback/);
	assert.equal(attempts, 1);
	p.lifecycle();
	p.control({ cmd: "resume" });
	await Promise.resolve();
	assert.equal(attempts, 1);
	assert.equal(p.queue.current, 1);
	const gate = Promise.withResolvers<void>();
	let resumes = 0;
	graph.state = "suspended";
	graph.resume = async () => {
		resumes++;
		await gate.promise;
		graph.state = "running";
	};
	audio.play = play;
	const tap = p.play();
	assert.equal(resumes, 1);
	assert.equal(audio.plays, 2);
	assert.equal(p.phase, "loading");
	gate.resolve();
	await tap;
	assert.equal(p.phase, "playing");
	assert.equal(p.queue.current, 1);
	p.disconnect();
});

test("passive hold preserves the existing route only if the OS restores it on time without media movement", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1000 });
	for (const mode of [
		"running",
		"pending",
		"native",
		"manual",
		"talk",
		"ended",
		"endThenPause",
		"pausedWithoutEvent",
		"deadline",
		"frozen",
		"drift",
		"closed",
		"disconnect",
		"replace",
	]) {
		const { p } = setup();
		p.configureDucking("owner", true);
		await p.select(0);
		const graph = Graph.all.at(-1)!;
		const audio = AudioStub.all.at(-1)!;
		const change = (state: string) => {
			graph.state = state;
			graph.onstatechange?.();
		};
		let attempts = 0;
		const gate = Promise.withResolvers<void>();
		graph.resume = async () => {
			attempts++;
			return gate.promise;
		};
		p.lifecycle();
		if (mode === "pending") change("suspended");
		change("interrupted");
		assert.equal(p.queueState().waitingForOutput, true);
		assert.equal(p.queueState().phase, "paused");
		assert.equal(audio.paused, false);
		assert.match(p.error, /Waiting for system audio/);
		gate.resolve();
		change("suspended");
		p.lifecycle();
		await new Promise((r) => setImmediate(r));
		assert.equal(attempts, 0);
		if (mode === "native") audio.pause();
		if (mode === "manual" || mode === "talk") p.pause(mode === "talk");
		if (mode === "disconnect") p.disconnect();
		if (mode === "replace") p.execute({ cmd: "replace", ids: ["B"] });
		if (mode === "ended" || mode === "endThenPause") {
			audio.ended = true;
			if (mode === "endThenPause") audio.pause();
			audio.onended?.();
		}
		if (mode === "closed") change("closed");
		if (mode === "pausedWithoutEvent") audio.paused = true;
		if (mode === "drift") {
			audio.currentTime += 0.26;
			audio.ontimeupdate?.();
		}
		if (mode === "frozen") t.mock.timers.setTime(Date.now() + 15000);
		else t.mock.timers.tick(mode === "deadline" ? 12000 : 4500);
		change("running");
		p.lifecycle();
		await Promise.resolve();
		assert.equal(audio.plays, 1, mode);
		assert.equal(attempts, 0, mode);
		assert.equal(p.queueState().waitingForOutput, undefined, mode);
		if (mode === "running" || mode === "pending") {
			assert.equal(p.phase, "playing");
			assert.equal(audio.paused, false);
			assert.equal(p.error, "");
		} else if (mode === "disconnect" || mode === "replace") assert.equal(p.phase, "idle");
		else {
			assert.equal(p.phase, mode === "talk" ? "talking" : "paused", mode);
			assert.equal(audio.paused, true, mode);
			assert.equal(p.queue.current, 0, mode);
		}
		if (mode === "native" || mode === "pausedWithoutEvent") assert.match(p.error, /Browser paused music/);
		if (mode === "deadline" || mode === "frozen") assert.match(p.error, /timed out/);
		if (mode === "drift") assert.match(p.error, /Track moved/);
		p.disconnect();
	}
});

test("end cannot advance ahead of a delayed interruption statechange", async () => {
	for (const state of ["closed", "interrupted", "suspended"])
		for (const pause of [false, true]) {
			const { p } = setup();
			p.configureDucking("owner", true);
			await p.select(0);
			const graph = Graph.all.at(-1)!;
			const audio = AudioStub.all.at(-1)!;
			graph.state = state;
			audio.ended = true;
			if (pause) audio.pause();
			audio.onended?.();
			graph.onstatechange?.();
			graph.state = "running";
			graph.onstatechange?.();
			await new Promise((r) => setImmediate(r));
			assert.equal(p.phase, "paused");
			assert.equal(p.track?.id, "A");
			assert.equal(audio.plays, 1);
			assert.equal(p.queueState().needsTap, true);
			p.disconnect();
		}
});

test("hidden browser suspension holds, attempts one wake only after return, keeps the same cue", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 5000 });
	const doc = { visibilityState: "visible" };
	Object.defineProperty(globalThis, "document", { value: doc, configurable: true });
	t.after(() => {
		Reflect.deleteProperty(globalThis, "document");
	});
	for (const mode of [
		"natural",
		"wake",
		"frozen",
		"denied",
		"native",
		"pause",
		"talk",
		"drift",
		"interrupted",
		"ended",
		"late",
	]) {
		const { p } = setup();
		doc.visibilityState = "visible";
		p.configureDucking("owner", true);
		await p.select(0);
		const graph = Graph.all.at(-1)!;
		const audio = AudioStub.all.at(-1)!;
		let attempts = 0;
		const change = (state: string) => {
			graph.state = state;
			graph.onstatechange?.();
		};
		graph.resume = async () => {
			attempts++;
			if (mode === "denied") throw Error("no");
			change("running");
		};
		doc.visibilityState = "hidden";
		p.lifecycle();
		if (mode === "late") graph.state = "suspended";
		else change("suspended");
		await Promise.resolve();
		assert.equal(attempts, 0, mode);
		if (mode !== "late") assert.equal(p.queueState().waitingForOutput, true, mode);
		if (mode === "natural") change("running");
		if (mode === "pause" || mode === "talk") p.pause(mode === "talk");
		if (mode === "native") audio.pause();
		if (mode === "ended") {
			audio.ended = true;
			audio.onended?.();
		}
		if (mode === "drift") {
			audio.currentTime = 17;
			audio.ontimeupdate?.();
		}
		if (mode === "interrupted") {
			change("interrupted");
			change("suspended");
		}
		if (mode === "frozen" || mode === "late") t.mock.timers.setTime(Date.now() + 13000);
		else t.mock.timers.tick(400);
		doc.visibilityState = "visible";
		p.lifecycle();
		p.lifecycle();
		await new Promise((r) => setImmediate(r));
		if (mode === "interrupted") change("running");
		assert.equal(attempts, Number(mode === "wake" || mode === "denied"), mode);
		assert.equal(audio.plays, 1, mode);
		assert.equal(p.queue.current, 0, mode);
		assert.equal(p.queueState().waitingForOutput, undefined, mode);
		assert.equal(
			p.phase,
			["natural", "wake", "interrupted"].includes(mode) ? "playing" : mode === "talk" ? "talking" : "paused",
			mode,
		);
		if (mode === "drift") {
			await p.play();
			assert.equal(audio.currentTime, 4);
			assert.equal(audio.plays, 2);
		}
		p.disconnect();
	}
});

test("focus is not a return; system pause, interrupted session and late suspension are not wake requests", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 2000 });
	const doc = { visibilityState: "visible" };
	const nav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
	const status = { audioSession: { state: "active" }, mediaSession: { playbackState: "none" } };
	Object.defineProperty(globalThis, "navigator", { value: status, configurable: true });
	Object.defineProperty(globalThis, "document", { value: doc, configurable: true });
	t.after(() => {
		Reflect.deleteProperty(globalThis, "document");
		if (nav) Object.defineProperty(globalThis, "navigator", nav);
	});
	for (const mode of ["focus", "system", "remote", "late", "second"]) {
		const { p } = setup();
		doc.visibilityState = "visible";
		status.audioSession.state = "active";
		status.mediaSession.playbackState = "none";
		p.configureDucking("owner", true);
		await p.select(0);
		const graph = Graph.all.at(-1)!;
		const audio = AudioStub.all.at(-1)!;
		let attempts = 0;
		graph.resume = async () => {
			attempts++;
			graph.state = "running";
			graph.onstatechange?.();
		};
		if (mode !== "focus") {
			doc.visibilityState = "hidden";
			p.lifecycle();
			await Promise.resolve();
		} else p.lifecycle();
		if (mode === "late") t.mock.timers.tick(2000);
		graph.state = "suspended";
		graph.onstatechange?.();
		if (mode === "system") status.audioSession.state = "interrupted";
		if (mode === "remote") status.mediaSession.playbackState = "paused";
		doc.visibilityState = "visible";
		p.lifecycle();
		await Promise.resolve();
		if (mode === "second") {
			graph.state = "suspended";
			graph.onstatechange?.();
			p.lifecycle();
			await Promise.resolve();
		}
		t.mock.timers.tick(350);
		assert.equal(attempts, Number(mode === "second"), mode);
		assert.equal(audio.plays, 1);
		assert.equal(p.queue.current, 0);
		p.disconnect();
	}
});

test("a real end while hidden cues once, no hidden media start or repeated command, tap plays that cue", async (t) => {
	const doc = { visibilityState: "visible" };
	Object.defineProperty(globalThis, "document", { value: doc, configurable: true });
	t.after(() => {
		Reflect.deleteProperty(globalThis, "document");
	});
	const { p } = setup();
	await p.select(0);
	const a = AudioStub.all.at(-1)!;
	doc.visibilityState = "hidden";
	p.lifecycle();
	a.ended = true;
	const done = a.onended!;
	a.pause();
	done();
	done();
	assert.equal(p.phase, "paused");
	assert.equal(p.queue.current, 1);
	assert.equal(p.queueState().needsTap, true);
	assert.equal(a.plays, 1);
	doc.visibilityState = "visible";
	p.lifecycle();
	p.control({ cmd: "resume" });
	await Promise.resolve();
	assert.equal(a.plays, 1);
	await p.play();
	assert.equal(a.plays, 2);
	assert.equal(p.queue.current, 1);
	p.disconnect();
});

test("duplex is read only; a suspended graph gets no lifecycle or agent wake during a trial", async (t) => {
	const session = { type: "auto", state: "active" };
	const doc = { visibilityState: "visible" };
	const nav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
	Object.defineProperty(globalThis, "navigator", { value: { audioSession: session }, configurable: true });
	Object.defineProperty(globalThis, "document", { value: doc, configurable: true });
	t.after(() => {
		Reflect.deleteProperty(globalThis, "document");
		if (nav) Object.defineProperty(globalThis, "navigator", nav);
	});
	for (const mode of ["normal", "released", "afterHide", "native", "talk", "agent", "auto"]) {
		const { p } = setup();
		doc.visibilityState = "visible";
		session.type = mode === "auto" || mode === "afterHide" ? "auto" : "play-and-record";
		p.configureDucking("owner", true);
		await p.select(0);
		const graph = Graph.all.at(-1)!;
		const audio = AudioStub.all.at(-1)!;
		let attempts = 0;
		graph.resume = async () => {
			attempts++;
			graph.state = "running";
			graph.onstatechange?.();
		};
		doc.visibilityState = "hidden";
		p.lifecycle();
		await Promise.resolve();
		if (mode === "released") session.type = "auto";
		if (mode === "afterHide") session.type = "play-and-record";
		graph.state = "suspended";
		graph.onstatechange?.();
		if (mode === "native") audio.pause();
		if (mode === "talk" || mode === "agent") p.pause(true);
		doc.visibilityState = "visible";
		p.lifecycle();
		await Promise.resolve();
		if (mode === "agent") p.control({ cmd: "resume" });
		await new Promise((r) => setImmediate(r));
		assert.equal(attempts, Number(mode === "auto"), mode);
		assert.equal(audio.plays, 1);
		assert.equal(p.queue.current, 0);
		assert.equal(session.type, mode === "auto" || mode === "released" ? "auto" : "play-and-record");
		graph.state = "running";
		graph.onstatechange?.();
		await Promise.resolve();
		assert.equal(audio.plays, 1);
		assert.equal(p.phase, mode === "native" || mode === "agent" ? "paused" : mode === "talk" ? "talking" : "playing");
		p.disconnect();
	}
});
