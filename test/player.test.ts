import assert from "node:assert/strict";
import test from "node:test";
import { limit, local } from "../local.ts";
import { Player } from "../player.ts";
import type { Track } from "../provider.ts";

const sample = new Blob([new Uint8Array(8)], { type: "audio/wav" });
const track = (title: string, load: Track["load"] = async () => sample) => ({ title, id: title, load });
const tick = () => new Promise((resolve) => setImmediate(resolve));
class AudioDouble {
	static all: AudioDouble[] = [];
	static deny = false;
	paused = true;
	src = "";
	onended?: () => void;
	onplaying?: () => void;
	onpause?: () => void;
	constructor() {
		AudioDouble.all.push(this);
	}
	async play() {
		if (AudioDouble.deny) throw new DOMException("tap", "NotAllowedError");
		this.paused = false;
		this.onplaying?.();
	}
	pause() {
		this.paused = true;
		this.onpause?.();
	}
	removeAttribute() {
		this.src = "";
	}
	load() {}
}
Object.defineProperty(globalThis, "Audio", { value: AudioDouble });
function setup(...tracks: Track[]) {
	const p = new Player();
	p.connect("owner", { name: "demo", tracks }, p.generation);
	p.execute({ cmd: "replace", ids: tracks.map((t) => t.id) });
	return p;
}

test("direct file selection filters unsupported empty files and folders", () => {
	const lib = local([new File([sample], "1.flac"), new File([], "empty.wav"), new File([sample], "image.png")]);
	assert.deepEqual(
		lib.tracks.map((t) => t.title),
		["1"],
	);
});

test("an old provider cannot replace another person or outlive disconnect", async () => {
	const load = Promise.withResolvers<Blob>();
	let closed = 0;
	const p = setup(track("a", () => load.promise));
	const late = p.select(0);
	const before = p.generation;
	p.disconnect();
	p.connect("b", { name: "second", tracks: [track("b")] }, p.generation);
	p.connect("a", { name: "stale", tracks: [track("a")], dispose: () => closed++ }, before);
	const n = AudioDouble.all.length;
	load.resolve(sample);
	await late;
	assert.equal(AudioDouble.all.length, n);
	assert.equal(closed, 1);
	assert.ok(p.belongsTo("b"));
	assert.equal(p.library?.name, "second");
	assert.equal(p.phase, "idle");
});

test("server failure, retries, invalid blobs, autoplay denial, and recovery", async () => {
	let n = 0;
	const p = setup(
		track("bad", async () => {
			throw Error("private detail");
		}),
		track("empty", async () => new Blob()),
		track("large", async () => ({ size: limit + 1 }) as Blob),
		track("good", async () => {
			n++;
			return sample;
		}),
	);
	for (const index of [0, 1, 2]) {
		await p.select(index);
		assert.equal(p.phase, "error");
		assert.ok(!p.error.includes("private"));
	}
	AudioDouble.deny = true;
	await p.select(3);
	assert.equal(p.phase, "paused");
	AudioDouble.deny = false;
	await p.play();
	assert.equal(p.phase, "playing");
	assert.equal(n, 1);
	p.disconnect();
});

test("pause and Talk block late ended and loading callbacks; natural end advances once", async () => {
	for (const mode of ["pause", "talk"] as const) {
		const load = Promise.withResolvers<Blob>();
		const p = setup(
			track("first"),
			track("next"),
			track("pending", () => load.promise),
		);
		await p.select(0);
		const audio = AudioDouble.all.at(-1)!;
		assert.deepEqual(p.execute({ cmd: mode }), { accepted: true });
		audio.onended?.();
		await tick();
		assert.equal(p.queue.current, 0);
		assert.equal(p.phase, mode === "talk" ? "talking" : "paused");
		await p.play();
		audio.pause();
		audio.onended?.();
		await tick();
		assert.equal(p.queue.current, 1);
		const pending = p.select(2);
		assert.deepEqual(p.execute({ cmd: mode }), { accepted: true });
		load.resolve(sample);
		await pending;
		assert.equal(p.phase, mode === "talk" ? "talking" : "paused");
		p.disconnect();
	}
});

test("search does not guess ambiguous requests or expose tracks; commands stop after disconnect", async () => {
	const p = setup(track("North wind"), track("North star"));
	assert.deepEqual(p.execute({ cmd: "play", query: "north" }), { error: "ambiguous" });
	assert.deepEqual(p.execute({ cmd: "play", query: "empty" }), { error: "no_match" });
	assert.deepEqual(p.execute({ cmd: "play", query: "NORTH STAR" }), { accepted: true });
	await tick();
	assert.equal(p.track?.title, "North star");
	assert.equal(p.queue.entries.length, 1);
	assert.deepEqual(p.execute({ cmd: "next" }), { error: "unavailable" });
	assert.deepEqual(p.execute({ cmd: "previous" }), { error: "unavailable" });
	p.execute({ cmd: "pause" });
	assert.equal(p.phase, "paused");
	assert.deepEqual(p.execute({ cmd: "talk" }), { error: "unavailable" });
	assert.equal(p.phase, "paused");
	p.execute({ cmd: "resume" });
	await tick();
	assert.equal(p.phase, "playing");
	p.disconnect();
	assert.deepEqual(p.execute({ cmd: "play" }), { error: "unavailable" });
});

test("empty Dropbox can refresh without re-authentication; disconnect invalidates late refresh", async () => {
	const p = new Player();
	const late = Promise.withResolvers<Track[]>();
	p.connect("a", { name: "Dropbox", tracks: [], refresh: () => late.promise }, p.generation);
	const old = p.refresh();
	p.disconnect();
	p.connect("b", { name: "Dropbox", tracks: [], refresh: async () => [track("new")] }, p.generation);
	late.resolve([track("old")]);
	await old;
	assert.equal(p.library?.tracks.length, 0);
	await p.refresh();
	assert.equal(p.library?.tracks[0].title, "new");
	p.disconnect();
});

test("discovery, facets, deterministic mixed order, explicit queue and no fallback beyond selection", async () => {
	const p = new Player();
	const items = [
		{ album: "A", disc: 2, track: 1, type: "mp3" },
		{ album: "B", disc: 1, track: 1, type: "wav" },
		{ album: "A", disc: 1, track: 2, type: "flac" },
		{ album: "A", disc: 1, track: 1, type: "m4a" },
	].map((meta, i) => ({ ...track(`Test ${i}`), ...meta, id: crypto.randomUUID() }));
	p.connect("a", { name: "Synthetic", tracks: items }, p.generation);
	const initial = JSON.parse(p.control({ cmd: "search", search: { text: "test", limit: 1 } }));
	assert.equal(initial.total, 4);
	assert.equal(initial.entries.length, 1);
	assert.deepEqual(initial.facets.album, [
		{ value: "A", count: 3 },
		{ value: "B", count: 1 },
	]);
	const selected = JSON.parse(p.control({ cmd: "search", search: { album: "A", sort: "album" } }));
	const ids = selected.entries.map((row: Track) => row.id);
	assert.deepEqual(ids, [items[3].id, items[2].id, items[0].id]);
	const edit = JSON.parse(p.control({ cmd: "replace", ids }));
	assert.equal(edit.total, 3);
	assert.equal(edit.current, -1);
	assert.equal(edit.phase, "idle");
	assert.equal(JSON.parse(p.control({ cmd: "inspect", offset: 1, limit: 1 })).entries[0].id, items[2].id);
	p.execute({ cmd: "start", position: 0, revision: edit.revision });
	await tick();
	for (const id of ids) {
		assert.equal(p.track?.id, id);
		AudioDouble.all.at(-1)?.onended?.();
		await tick();
	}
	assert.equal(p.phase, "paused");
	assert.equal(p.track?.id, ids[2]);
	p.disconnect();
});

test("queue edits preserve cue under reordering, duplicates and manual pauses, stale edits cannot redirect", async () => {
	const p = setup(track("a"), track("b"), track("c"));
	const revision = p.queue.revision;
	await p.select(1);
	const beforePause = p.queue.revision;
	p.pause(true);
	assert.deepEqual(p.execute({ cmd: "start", revision: beforePause }), { error: "stale" });
	const count = AudioDouble.all.length;
	assert.deepEqual(p.execute({ cmd: "remove", position: 0, revision }), { error: "stale" });
	p.execute({ cmd: "move", position: 1, to: 0, revision: p.queue.revision });
	assert.equal(p.queue.current, 0);
	assert.equal(p.phase, "talking");
	p.execute({ cmd: "insertNext", ids: ["c", "b"] });
	p.execute({ cmd: "append", ids: ["a"] });
	assert.deepEqual(
		p.queue.entries.map((t) => t.title),
		["b", "c", "b", "a", "c", "a"],
	);
	p.execute({ cmd: "next" });
	assert.equal(p.phase, "talking");
	assert.equal(p.track?.title, "c");
	p.execute({ cmd: "remove", position: 0, revision: p.queue.revision });
	assert.equal(p.queue.current, 0);
	assert.equal(p.track?.title, "c");
	p.execute({ cmd: "pause" });
	p.execute({ cmd: "next" });
	assert.equal(p.phase, "paused");
	assert.equal(AudioDouble.all.length, count);
	p.execute({ cmd: "remove", position: 1, revision: p.queue.revision });
	assert.equal(p.phase, "idle");
	assert.equal(p.queue.current, -1);
	const before = p.queueState();
	assert.deepEqual(p.execute({ cmd: "replace", ids: ["a", "stale"] }), { error: "stale" });
	assert.deepEqual(p.queueState(), before);
	p.execute({ cmd: "clear", revision: before.revision });
	assert.equal(p.queue.entries.length, 0);
	assert.deepEqual(p.execute({ cmd: "play" }), { error: "unavailable" });
	p.disconnect();
});

test("clear while loading cancels late playback and bounds all mutations", async () => {
	const load = Promise.withResolvers<Blob>();
	const p = setup(track("a", () => load.promise));
	const count = AudioDouble.all.length;
	const pending = p.select(0);
	const revision = p.queue.revision;
	assert.deepEqual(p.execute({ cmd: "clear" }), { error: "invalid" });
	assert.deepEqual(p.execute({ cmd: "start", position: -1, revision }), { error: "invalid" });
	assert.deepEqual(p.execute({ cmd: "append", ids: Array(101).fill("a") }), { error: "invalid" });
	p.execute({ cmd: "clear", revision });
	load.resolve(sample);
	await pending;
	assert.equal(AudioDouble.all.length, count);
	assert.equal(p.track, undefined);
	for (let i = 0; i < 10; i++) p.execute({ cmd: "append", ids: Array(100).fill("a") });
	assert.equal(p.queue.entries.length, 1000);
	assert.deepEqual(p.execute({ cmd: "append", ids: ["a"] }), { error: "full" });
	p.disconnect();
});

test("refresh reconciles removed files, preserves a paused cue and never expands the queue", async () => {
	const p = new Player();
	let files = [track("a"), track("b")];
	p.connect("a", { name: "Dropbox", tracks: files, refresh: async () => files }, p.generation);
	p.execute({ cmd: "replace", ids: ["a", "b"] });
	await p.select(1);
	const before = p.queue.revision;
	AudioDouble.all.at(-1)?.pause();
	assert.deepEqual(p.execute({ cmd: "start", revision: before, position: 0 }), { error: "stale" });
	files = [track("b"), track("c")];
	await p.refresh();
	assert.equal(p.phase, "paused");
	assert.equal(p.queue.current, 0);
	assert.equal(p.queue.entries.length, 1);
	assert.equal(p.track?.id, "b");
	files = [track("c")];
	await p.refresh();
	assert.equal(p.phase, "idle");
	assert.equal(p.track, undefined);
	assert.equal(p.queue.entries.length, 0);
	p.disconnect();
});

test("prefetch only the next selected track; edit cancels stale bytes and duplicate end does not skip", async () => {
	const seen: string[] = [];
	const aborted: string[] = [];
	const p = setup(
		...["a", "b", "c", "d"].map((id) =>
			track(id, async (signal) => {
				seen.push(id);
				signal.addEventListener("abort", () => aborted.push(id));
				return sample;
			}),
		),
	);
	p.execute({ cmd: "replace", ids: ["a", "c", "b"] });
	await p.select(0);
	await tick();
	assert.deepEqual(seen, ["a", "c"]);
	p.execute({ cmd: "move", position: 2, to: 1, revision: p.queue.revision });
	await tick();
	assert.deepEqual(aborted, ["c"]);
	assert.deepEqual(seen, ["a", "c", "b"]);
	const audio = AudioDouble.all.at(-1)!;
	const first = audio.onended!;
	audio.paused = true;
	first();
	first();
	await tick();
	assert.equal(p.track?.id, "b");
	assert.equal(p.phase, "playing");
	assert.equal(AudioDouble.all.at(-1), audio);
	assert.deepEqual(seen, ["a", "c", "b", "c"]);
	audio.paused = true;
	audio.onended?.();
	await tick();
	assert.equal(p.track?.id, "c");
	assert.equal(AudioDouble.all.at(-1), audio);
	assert.equal(seen.length, 4);
	audio.paused = true;
	audio.onended?.();
	assert.equal(p.phase, "paused");
	p.disconnect();
});

test("slow successor cannot outlive manual interruption, queue replacement, or disconnect", async () => {
	for (const mode of ["talk", "pause", "replace", "disconnect", "finish"]) {
		const next = Promise.withResolvers<Blob>();
		let read = 0;
		let held: AbortSignal | undefined;
		const p = setup(
			track("a"),
			track("b", async (signal) => {
				read++;
				held = signal;
				return next.promise;
			}),
		);
		await p.select(0);
		await tick();
		assert.equal(read, 1);
		const audio = AudioDouble.all.at(-1)!;
		audio.paused = true;
		audio.onended?.();
		assert.equal(p.phase, "loading");
		if (mode === "disconnect") p.disconnect();
		else if (mode === "replace") p.execute({ cmd: "replace", ids: ["a"] });
		else if (mode !== "finish") p.pause(mode === "talk");
		next.resolve(sample);
		await tick();
		assert.equal(read, 1);
		assert.equal(held?.aborted, mode !== "finish");
		assert.equal(audio.paused, mode !== "finish");
		assert.equal(
			p.phase,
			mode === "finish" ? "playing" : mode === "talk" ? "talking" : mode === "pause" ? "paused" : "idle",
		);
		p.disconnect();
	}
});

test("stalled fetch and deferred browser play expire without replay; user can retry the same cue", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
	const load = Promise.withResolvers<Blob>();
	const start = Promise.withResolvers<void>();
	const p = setup(
		track("a"),
		track("b"),
		track("c", () => load.promise),
	);
	await p.select(0);
	await tick();
	const audio = AudioDouble.all.at(-1)!;
	const play = audio.play.bind(audio);
	audio.paused = true;
	audio.play = () => start.promise;
	audio.onended?.();
	await tick();
	assert.equal(p.phase, "loading");
	t.mock.timers.tick(8001);
	assert.equal(p.phase, "paused");
	assert.match(p.error, /delayed/);
	start.resolve();
	await tick();
	assert.equal(p.phase, "paused");
	assert.equal(p.track?.title, "b");
	audio.play = play;
	await p.play();
	assert.equal(p.phase, "playing");
	audio.paused = true;
	audio.onended?.();
	await tick();
	t.mock.timers.tick(45001);
	assert.equal(p.phase, "error");
	assert.match(p.error, /timed out/);
	load.resolve(sample);
	await tick();
	assert.equal(p.phase, "error");
	p.disconnect();
});

test("revoking agent access cancels a pending agent start, not a manual selection", async () => {
	for (const manual of [false, true]) {
		const load = Promise.withResolvers<Blob>();
		const p = setup(track("a", () => load.promise));
		if (manual) void p.select(0);
		else p.control({ cmd: "start", position: 0, revision: p.queue.revision });
		assert.equal(p.phase, "loading");
		p.revokeAccess();
		load.resolve(sample);
		await tick();
		assert.equal(p.phase, manual ? "playing" : "paused");
		p.disconnect();
	}
});

test("a fresh hidden Play can use a cue once; browser refusal does not retry", async () => {
	const p = setup(track("a"));
	const page = { visibilityState: "visible" };
	Object.defineProperty(globalThis, "document", { value: page, configurable: true });
	let grants = 0;
	try {
		p.configureShared("owner", true);
		p.receiver.prepare();
		p.receiver.gesture?.();
		await tick();
		const primer = AudioDouble.all.at(-1)!;
		const token = { signal: new AbortController().signal, finish: () => true };
		p.receiver.ready({
			epoch: 3,
			sampleRate: 48000,
			available: false,
			revoke() {},
			requestStart() {
				grants++;
				return token;
			},
			usePrepared(_, proof) {
				return proof === token;
			},
			async decode() {
				throw Error("unsupported");
			},
		});
		page.visibilityState = "hidden";
		p.execute({ cmd: "play" });
		await tick();
		assert.equal(grants, 0);
		assert.equal(p.queueState().needsTap, true);
		let calls = 0;
		primer.play = async () => {
			calls++;
			throw new DOMException("denied", "NotAllowedError");
		};
		p.control({ cmd: "play" });
		await tick();
		assert.equal(grants, 1);
		assert.equal(calls, 1);
		assert.equal(p.phase, "paused");
		p.control({ cmd: "play" });
		await tick();
		page.visibilityState = "visible";
		p.lifecycle();
		await tick();
		assert.equal(grants, 1);
		assert.equal(calls, 1);
		assert.equal(primer.paused, true);
	} finally {
		p.disconnect();
		Reflect.deleteProperty(globalThis, "document");
	}
});
