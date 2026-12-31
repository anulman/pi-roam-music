import assert from "node:assert/strict";
import { test } from "node:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import { Player } from "../player.ts";
import { decodeQueue, encodeQueue } from "../providers/cloud/queue-store.ts";
import { deviceKey } from "../providers/cloud/vault.ts";
import { Queue } from "../queue.ts";
import { identify, QueueJournal, type QueueStore, restoreQueue, type SavedQueue, snapshot } from "../queue-memory.ts";
import { bind } from "./fixture.ts";

const make = (key: string) => {
	const track = { id: crypto.randomUUID(), title: "Duplicate title", load: async () => new Blob(["sample"]) };
	identify(track, key);
	return track;
};
const saved = { items: ["A", "B", "A", "C"], cue: 2, seconds: 36 };
test("encrypted snapshot is bound to owner, authorization, device and transaction", async () => {
	const key = await deviceKey();
	const r = await encodeQueue(key, "alice", "lib", saved);
	assert.deepEqual(await decodeQueue(key, "alice", "lib", r), saved);
	await assert.rejects(decodeQueue(key, "other", "lib", r));
	await assert.rejects(decodeQueue(key, "alice", "other", r));
	await assert.rejects(decodeQueue(await deviceKey(), "alice", "lib", r));
	await assert.rejects(decodeQueue(key, "alice", "lib", { ...r, token: "other" }));
	const empty = await encodeQueue(key, "alice", "lib", { items: [], cue: -1, seconds: 0 });
	assert.equal(empty.data, undefined);
});
test("new handles, same revision only; removed cue is not transferred to a different track", () => {
	const tracks = ["C", "A", "newB"].map(make);
	const restored = restoreQueue(saved, tracks);
	assert.equal(restored.cue, 1);
	assert.equal(restored.seconds, 36);
	assert.equal(restored.missing, 1);
	const gone = restoreQueue({ ...saved, cue: 1 }, tracks);
	assert.equal(gone.cue, -1);
	assert.equal(gone.seconds, 0);
	assert.deepEqual(restoreQueue(saved, [...tracks, make("A")]).entries, [tracks[0]]);
	for (const obj of [
		{ ...saved, cue: 4 },
		{ ...saved, items: Array(1001).fill("A") },
		{ ...saved, seconds: -1 },
	])
		assert.throws(() => restoreQueue(obj, tracks));
});
test("coalesced pending clear wins; stale writer does not issue any more writes", async () => {
	const tracks = ["A", "B", "C"].map(make);
	const queue = new Queue();
	let writes = 0;
	const messages: string[] = [];
	const gate = Promise.withResolvers<boolean>();
	const records: SavedQueue[] = [];
	const store: QueueStore = {
		async write(value) {
			records.push(value);
			return ++writes === 1 ? gate.promise : false;
		},
	};
	const journal = new QueueJournal(store, queue, 0, (m) => messages.push(m));
	queue.restore(tracks, 1);
	journal.checkpoint(queue, 2);
	journal.checkpoint(queue, 12);
	queue.edit({ cmd: "clear", revision: queue.revision }, tracks);
	journal.checkpoint(queue, 0);
	gate.resolve(true);
	await new Promise((r) => setImmediate(r));
	assert.equal(writes, 2);
	assert.deepEqual(records[1], { items: [], cue: -1, seconds: 0 });
	queue.restore(tracks, 0);
	journal.checkpoint(queue, 8);
	assert.equal(writes, 2);
	assert.match(messages.at(-1)!, /another tab/);
});
test("restore does not load audio, keeps selected duplicate on reorder, seeks only after explicit play", async () => {
	let loads = 0;

	const tracks = ["A", "B", "C"].map(make);
	for (const t of tracks)
		t.load = async () => {
			loads++;
			return new Blob(["stub"]);
		};
	const p = new Player();
	const writes: SavedQueue[] = [];
	p.connect("x", { remembered: true, name: "fixture", tracks }, 0, {
		initial: saved,
		async write(value) {
			writes.push(value);
			return true;
		},
	});
	assert.equal(p.phase, "paused");
	assert.equal(p.queue.current, 2);
	assert.equal(loads, 0);
	assert.equal(writes.length, 0);
	p.execute({ cmd: "move", position: 2, to: 1, revision: p.queue.revision });
	assert.equal(p.queue.current, 1);
	assert.equal(writes[0].seconds, 36);
	const out = bind(p, "x");
	p.play();
	assert.equal(out.state.position, 36);
	assert.equal(out.items?.current.title, tracks[0].title);
	out.report("playing", 43);
	p.pause();
	await new Promise((r) => setImmediate(r));
	assert.equal(writes.at(-1)?.seconds, 43);
	p.disconnect();
});
propTest(
	"ordered duplicates map only to exact surviving revisions, with no remote handles",
	{ maxRuns: 100 },
	property(gen.int({ min: 0, max: 30 }), gen.int({ min: 0, max: 29 }), (length, which) => {
		const original = ["A", "B", "C"].map(make);
		const queue = new Queue();
		const cue = length ? which % length : -1;
		queue.restore(
			Array.from({ length }, (_, i) => original[i % 3]),
			cue,
		);
		const record = snapshot(queue, 123);
		const a = make("A"),
			c = make("C");
		const result = restoreQueue(record, [c, a]);
		assert.deepEqual(
			result.entries,
			record.items.filter((k) => k !== "B").map((k) => (k === "A" ? a : c)),
		);
		assert.equal(
			result.cue,
			cue < 0 || cue % 3 === 1 ? -1 : cue - record.items.slice(0, cue).filter((k) => k === "B").length,
		);
		assert.ok(!JSON.stringify(record).includes(original[0].id));
	}),
);

test("a restored cue can resume after the output first refused it", () => {
	const player = new Player();
	const output = bind(player);
	player.connect("owner", { remembered: true, name: "fixture", tracks: ["A", "B", "C"].map(make) }, 0, {
		initial: saved,
		async write() {
			return true;
		},
	});
	const dispatch = output.dispatch.bind(output);
	output.dispatch = (cmd) => cmd.type !== "play" && dispatch(cmd);
	assert.deepEqual(player.control({ cmd: "resume" }), { error: "unavailable" });
	output.dispatch = dispatch;
	output.state.prepared = true;
	output.report("idle");
	assert.equal(output.items, undefined);
	assert.deepEqual(player.control({ cmd: "resume" }), { accepted: true });
	assert.equal(player.queue.current, saved.cue);
	assert.equal(output.state.position, saved.seconds);
});

test("reload marker follows only the same saved cue, not another occurrence or a later Pause", () => {
	const q = new Queue();
	const a = make("A");
	q.restore([a, a], 0);
	const journal = new QueueJournal({ write: async () => true }, q, 0, () => {});
	journal.checkpoint(q, 1);
	const first = journal.resume(q);
	assert.ok(first);
	assert(!first.includes(a.id));
	journal.checkpoint(q, 5);
	assert.equal(journal.resume(q), first);
	q.cue(1);
	assert.equal(journal.resume(q), undefined);
	journal.checkpoint(q, 0);
	assert.notEqual(journal.resume(q), first);
	q.invalidate();
	assert.equal(journal.resume(q), undefined);
});

test("seek storms keep every UI update but save leading, trailing and boundary positions", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let now = 0;
	t.mock.method(performance, "now", () => now);
	const tick = async (ms: number) => {
		now += ms;
		t.mock.timers.tick(ms);
		await new Promise((resolve) => setImmediate(resolve));
	};
	const p = new Player();
	const out = bind(p);
	const writes: SavedQueue[] = [];
	p.connect("owner", { remembered: true, name: "fixture", tracks: ["A", "B", "C"].map(make) }, 0, {
		initial: saved,
		async write(record) {
			writes.push(record);
			return true;
		},
	});
	p.play();
	const positions = () => writes.map((r) => r.seconds);
	const seek = (at: number) => {
		assert(p.seek(at, p.seekToken));
		out.dispatchEvent(new Event("seeked"));
		assert.equal(p.position, at);
	};
	let changes = 0;
	p.subscribe(() => changes++);
	for (let i = 0; i < 600; i++) {
		seek(i % 2 ? 223 + Math.floor(i / 200) : 8);
		await tick(5);
	}
	assert(changes >= 600);
	assert.equal(out.commands.filter((c) => c.type === "seek").length, 600);
	assert.deepEqual(positions(), [8, 223, 224, 225]);
	seek(221);
	await tick(999);
	assert.deepEqual(positions(), [8, 223, 224, 225]);
	await tick(1);
	assert.deepEqual(positions(), [8, 223, 224, 225, 221]);
	seek(45);
	p.pause();
	await tick(0);
	assert.equal(writes.at(-1)?.seconds, 45);
	seek(60);
	seek(9);
	await tick(1000);
	assert.deepEqual(positions().slice(-2), [60, 9]);
	seek(52);
	p.select(1);
	await tick(2000);
	assert.equal(writes.at(-1)?.cue, 1);
	assert.equal(writes.at(-1)?.seconds, 0);
	seek(19);
	seek(43);
	p.lifecycle();
	await tick(0);
	assert.equal(writes.at(-1)?.seconds, 43);
	seek(12);
	seek(94);
	p.disconnect();
	await tick(0);
	assert.equal(writes.at(-1)?.seconds, 94);
	const count = writes.length;
	await tick(3000);
	assert.equal(writes.length, count);
});

test("only native Stop of the current private occurrence forgets the saved cue, not the queue", async () => {
	const p = new Player();
	const out = bind(p);
	const writes: SavedQueue[] = [];
	const tracks = ["A", "B", "C"].map(make);
	const library = { remembered: true, name: "fixture", tracks };
	p.connect("owner", library, 0, {
		initial: saved,
		async write(value) {
			writes.push(value);
			return true;
		},
	});
	p.play();
	const old = out.snapshot();
	p.pause();
	out.dispatch({ type: "stop" });
	assert.equal(p.phase, "paused");
	assert.equal(p.position, 36);
	assert.equal(p.queue.current, 2);
	p.play();
	p.pause();
	const current = out.snapshot();
	assert(current.id && old.id !== current.id);
	const stop = (detail: typeof old) => out.dispatchEvent(new CustomEvent("native-stop", { detail }));
	stop(old);
	assert.equal(p.phase, "paused");
	assert.equal(p.position, 36);
	const revision = p.queue.revision;
	stop(current);
	out.dispatch({ type: "stop" });
	await new Promise((r) => setImmediate(r));
	assert.equal(p.library, library);
	assert.equal(p.phase, "idle");
	assert.equal(p.queue.current, -1);
	assert.equal(p.position, 0);
	assert(!p.track);
	assert(!p.hasPlayback);
	assert.notEqual(p.queue.revision, revision);
	assert.deepEqual(p.execute({ cmd: "resume" }), { error: "unavailable" });
	assert.deepEqual(writes.at(-1), { items: saved.items, cue: -1, seconds: 0 });
	const reload = new Player();
	reload.connect("owner", library, 0, {
		initial: writes.at(-1),
		async write() {
			return true;
		},
	});
	assert.equal(reload.queue.entries.length, 4);
	assert(!reload.track);
	assert.equal(reload.phase, "idle");
});
