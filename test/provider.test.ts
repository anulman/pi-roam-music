import assert from "node:assert/strict";
import test from "node:test";
import { local } from "../local.ts";
import { Player } from "../player.ts";
import { source } from "../source.ts";
import { bind } from "./fixture.ts";

const open = () => new AbortController().signal;
const sample = () => local([new File(["01234"], "One.wav"), new File(["56789"], "Two.opus")]);

test("all picker codecs admit large tracks with bounded disposable buffers and no local handles", async () => {
	const body = new Blob(Array(65).fill(new Blob([new Uint8Array(1024 * 1024)])));
	for (const [ext, mime] of Object.entries({
		wav: "wav",
		flac: "flac",
		mp3: "mpeg",
		m4a: "mp4",
		opus: "ogg",
		ogg: "ogg",
		aac: "aac",
		aif: "aiff",
		aiff: "aiff",
	})) {
		const file = new File([body, "end"], `fixture.${ext}`);
		const track = local([file]).tracks[0];
		const capability = source(track);
		const item = capability.item;
		assert.equal(item.mime, `audio/${mime}`);
		assert.equal(item.size, file.size);
		const direct = item.blob!(open());
		assert.ok(direct instanceof Blob && !(direct instanceof File));
		assert.equal(direct.type, `audio/${mime}`);
		assert.equal(direct.size, file.size);
		assert.equal(await direct.slice(body.size).text(), "end");
		assert.throws(() => item.blob!(AbortSignal.abort()), { name: "AbortError" });
		assert.notEqual(item.id, track.id);
		assert.ok(!JSON.stringify(item).includes(track.id));
		const read = () => item.read(body.size, 3, open());
		const bytes = await read();
		assert.equal(bytes.buffer.byteLength, 3);
		const copy = structuredClone(bytes, { transfer: [bytes.buffer] });
		assert.equal(bytes.byteLength, 0);
		assert.deepEqual(await read(), copy);
		assert.equal(new TextDecoder().decode(copy), "end");
		for (const [start, n] of [
			[-1, 1],
			[0, 0],
			[1, 262145],
			[body.size, 4],
			[NaN, 2],
		])
			await assert.rejects(item.read(start, n, open()));
		capability.close();
		await assert.rejects(read(), { name: "AbortError" });
		assert.throws(() => item.blob!(open()), { name: "AbortError" });
	}
});

test("one lazy server request is shared until all consumers cancel; revocation cancels the last one", async () => {
	const gate = Promise.withResolvers<Blob>();
	const signals: AbortSignal[] = [];
	const adapter = source({
		title: "fixture",
		id: "hidden",
		load(signal) {
			signals.push(signal);
			return gate.promise;
		},
	});
	assert.equal(signals.length, 0);
	const first = new AbortController();
	const pending = adapter.item.length!(first.signal);
	const direct = adapter.item.blob!(open());
	const second = adapter.item.read(1, 2, open());
	first.abort();
	await assert.rejects(pending);
	assert.equal(signals.length, 1);
	assert.ok(!signals[0].aborted);
	gate.resolve(new Blob(["abc"]));
	assert.deepEqual(await second, new Uint8Array([98, 99]));
	assert.equal(await adapter.item.length!(open()), 3);
	assert.equal(await (await direct).text(), "abc");
	assert.equal(signals.length, 1);
	adapter.close();
	await assert.rejects(adapter.item.length!(open()));
	await assert.rejects(async () => adapter.item.blob!(open()), { name: "AbortError" });
	assert.ok(signals[0].aborted);
});

test("server failures and invalid blobs allow an explicit retry, never a silent retry", async () => {
	let attempts = 0;
	const { item } = source({
		id: "x",
		title: "file",
		async load() {
			attempts++;
			if (attempts === 1) throw Error();
			return new Blob([attempts === 2 ? "" : "valid"]);
		},
	});
	await assert.rejects(item.length!(open()));
	assert.equal(attempts, 1);
	await assert.rejects(item.length!(open()));
	assert.equal(attempts, 2);
	assert.equal(await item.length!(open()), 5);
});

test("agent grant loss closes every adjacent occurrence; manual starts survive it; owner loss revokes all", async () => {
	const p = new Player();
	const output = bind(p);
	const files = sample();
	p.connect("owner", files, 0);
	const ids = files.tracks.map((t) => t.id);
	p.execute({ cmd: "replace", ids: [...ids, ...ids] });
	p.control({ cmd: "start", revision: p.queue.revision, position: 1 });
	const old = output.items!;
	const token = p.seekToken;
	output.dispatch({ type: "next" });
	assert.equal(p.queue.current, 2);
	assert.equal(p.seek(41, token), false);
	output.report("suspended", 87);
	p.lifecycle();
	assert.equal(p.phase, "paused");
	assert.equal(p.position, 87);
	assert.equal(p.queueState().waitingForOutput, true);
	p.revokeAccess();
	assert.equal(output.items, undefined);
	for (const item of Object.values(old)) await assert.rejects(item.read(0, 1, open()));
	p.play();
	const manual = output.items!.current;
	p.revokeAccess();
	assert.equal((await manual.read(0, 1, open()))[0], 48);
	output.live.abort();
	await assert.rejects(manual.read(0, 1, open()));
	assert.equal(p.phase, "paused");
});

test("lock controls and shared playback follow the bound library without starting music", () => {
	const p = new Player();
	const out = bind(p);
	for (const person of ["owner", "other", "owner"]) {
		p.connect(person, sample(), p.generation);
		const policy = out.commands.at(-1);
		assert.ok(policy?.type === "configure");
		assert.equal(policy.lock, person === "owner");
		assert.equal(policy.shared, person === "owner");
		assert.equal(out.items, undefined);
		p.disconnect();
	}
});

test("range preparation follows only the bound person's library and ends on disconnect", () => {
	const p = new Player();
	const out = bind(p);
	const ranges = () => {
		const policy = out.commands.at(-1);
		assert.ok(policy?.type === "configure");
		return policy.ranges;
	};
	const restore = open();
	p.beginRestore("other", restore);
	assert.equal(ranges(), false);
	p.beginRestore("owner", restore);
	assert.equal(ranges(), true);
	p.cancelRestore(restore);
	assert.equal(ranges(), false);
	p.connect("owner", { name: "Cloud", ranges: true, tracks: [], refresh: async () => [] }, 0);
	assert.equal(ranges(), true);
	p.disconnect();
	assert.equal(ranges(), false);
	p.connect("owner", sample(), p.generation);
	assert.equal(ranges(), false);
	assert.ok(out.commands.every((command) => command.type === "configure"));
});

test("native and range capabilities stay distinct; unsupported queries leave the active queue intact", async () => {
	const library = local([new File(["a"], "one.mp3"), new File(["b"], "two.other", { type: "audio/webm" })]);
	const p = new Player();
	const out = bind(p);
	const asked: string[] = [];
	Object.assign(out, {
		supports(mime: string, source: string) {
			asked.push(`${source}:${mime}`);
			return source === "blob" || mime === "audio/flac";
		},
	});
	const remote = {
		id: "range",
		title: "three",
		type: "mp3",
		file: {
			size: 5,
			read: async () => {
				throw Error("no reads expected");
			},
		},
	};
	const tracks = [...library.tracks, remote];
	p.connect("owner", { name: "demo", tracks }, 0);
	assert.deepEqual(tracks.map(p.playable), [true, true, false]);
	assert.deepEqual(asked, ["blob:audio/mpeg", "blob:audio/webm", "range:audio/mpeg"]);
	assert.equal(p.playOnly(tracks[0]), true);
	assert.deepEqual(p.control({ cmd: "play", query: "three" }), { error: "unavailable" });
	assert.equal(p.track, tracks[0]);
	assert.equal(p.phase, "playing");
	assert.equal(p.formatsFor("other"), undefined);
	p.disconnect();
});

test("explicit unsupported selection preserves live cue, native and agent Next cannot start it", () => {
	const p = new Player();
	const out = bind(p);
	Object.assign(out, { supports: (mime: string) => mime === "audio/wav" });
	const lib = sample();
	p.connect("owner", lib, 0);
	p.execute({ cmd: "replace", ids: lib.tracks.map((t) => t.id) });
	assert.equal(p.select(0), true);
	const cue = out.items;
	const revision = p.queue.revision;
	assert.equal(cue?.next, undefined);
	assert.equal(p.select(1), false);
	assert.deepEqual(p.control({ cmd: "start", position: 1, revision }), { error: "unavailable" });
	assert.deepEqual(p.control({ cmd: "next" }), { error: "unavailable" });
	assert.equal(p.phase, "playing");
	assert.equal(p.queue.current, 0);
	assert.equal(p.queue.revision, revision);
	assert.equal(out.items, cue);
	assert.match(p.error ?? "", /unsupported/);
	assert.equal(p.select(0), true);
	assert.equal(p.error, "");
	p.disconnect();
});

test("a refused start cannot hide suspension or a stream fault, or outlive its queue", () => {
	const p = new Player();
	const out = bind(p);
	Object.assign(out, { supports: (mime: string) => mime === "audio/wav" });
	const lib = local([new File(["a"], "1.wav"), new File(["b"], "2.mp3"), new File(["c"], "3.wav")]);
	p.connect("owner", lib, 0);
	p.execute({ cmd: "replace", ids: lib.tracks.map((t) => t.id) });
	p.select(0);
	assert.equal(p.select(1), false);
	assert.match(p.error, /unsupported/);
	out.report("suspended");
	assert.match(p.error, /suspended/);
	out.state.reason = "stream";
	out.report("error");
	assert.match(p.error, /stream/);
	out.report("playing");
	p.execute({ cmd: "remove", position: 1, revision: p.queue.revision });
	assert.equal(p.error, "");
	assert.ok(out.dispatch({ type: "next" }));
	assert.equal(p.track, lib.tracks[2]);
	assert.equal(p.error, "");
	out.state.reason = "stream";
	out.report("error");
	assert.match(p.error, /stream/);
	p.disconnect();
});
