import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { checkValue } from "@earendil-works/pi-roam/v1";
import { JukeAction, type JukeCommand, JukeProposal } from "../commands/jukebox.ts";
import { SessionQueue } from "../commands/session-queue.ts";
import { SessionStore } from "../commands/session-store.ts";
import type { SessionTransport } from "../commands/transport.ts";

const item = (title: string) => ({ key: crypto.randomUUID(), title, duration: 0 });
function fixture(commit?: () => boolean) {
	const rights = { admin: false, manage: true, guard: crypto.randomUUID() };
	const audio: SessionTransport = {
		epoch: 0,
		open: () => ({ lease: crypto.randomUUID(), seq: 0, local: "paused" }),
		close: (p) => {
			p.lease = "";
		},
		view: (p) => ({ ...p, epoch: 0, barrier: "", pos: 0, at: 0, rate: 1, playing: 0, joined: 0 }),
		snapshot: () => ({ pos: 0, rate: 1, playing: false }),
		delay: () => undefined,
		advance: () => false,
		change: () => true,
		shared: () => true,
		report: () => true,
		dispose: () => {},
	};
	const queue = new SessionQueue("a", { open: () => audio }, true, undefined, commit);
	const page = audio.open();
	const view = () => queue.view(page, rights);
	const act = (action: Pick<JukeCommand, "op"> & Partial<JukeCommand>, manage = true) =>
		queue.act(
			page,
			{
				lease: page.lease,
				revision: queue.revision,
				epoch: audio.epoch,
				seq: page.seq + 1,
				...action,
			},
			0,
			{ ...rights, manage },
		);
	return { queue, page, view, act, close: () => audio.close(page, 0) };
}

test("reordering duplicate titles keeps the selected occurrence and rejects stale edits", () => {
	const { act, view } = fixture();
	const a = item("Same"),
		b = item("Same");
	assert(act({ op: "replace", tracks: [a, b], index: 1 }));
	const revision = view().revision;
	assert(act({ op: "move", index: 1, to: 0 }));
	assert.equal(act({ op: "remove", index: 0, revision }), false);
	assert.equal(act({ op: "append", tracks: [a] }), false);
	assert.equal(view().index, 0);
	assert.equal(view().queue[0].key, b.key);
	assert(act({ op: "remove", index: 0 }));
	assert.equal(view().queue[0].key, a.key);
	assert(act({ op: "replace", tracks: [a] }));
	assert.notEqual(view().queue[0].insertedAt, revision);
});

test("a listener can pause but cannot alter the queue without management rights", () => {
	const { act, view } = fixture();
	assert(act({ op: "replace", tracks: [item("First"), item("Second")] }));
	assert(act({ op: "pause" }, false));
	const before = view();
	for (const op of ["next", "stop", "clear", "reset", "seek", "select", "replace"] as const)
		assert.equal(act({ op, index: 1, tracks: [item("Third")], pos: 5 }, false), false);
	assert.deepEqual(view(), before);
});

test("duplicate commands and commands from a retired listener cannot replace the queue", () => {
	const { act, page, view, close } = fixture();
	const { lease } = page;
	assert(act({ op: "replace", tracks: [item("First")] }));
	assert.equal(act({ op: "clear", seq: 1 }), false);
	close();
	assert.equal(act({ op: "replace", lease, tracks: [item("Second")] }), false);
	assert.equal(view().queue[0].title, "First");
});

test("server checkpoints retain shared occurrences only; cursor changes never replace the queue", (t) => {
	const db = new DatabaseSync(":memory:");
	t.after(() => db.close());
	const store = new SessionStore(db, (id) => `hash-${id}`);
	const queue = [
		{ ...item("same"), insertedAt: 1 },
		{ ...item("same"), insertedAt: 2 },
	];
	const a = { queue, index: 1, pos: 4500 };
	const b = { queue: queue.slice(0, 1), index: 0, pos: 10 };
	store.save("a", a);
	store.save("b", b);
	db.exec("UPDATE jukebox SET rate=CASE WHEN selected=1 THEN 2 ELSE 0.5 END");
	const saved = store.load("a");
	assert.deepEqual(saved, a);
	assert(saved);
	db.exec(`CREATE TRIGGER reject_track_updates BEFORE INSERT ON jukebox BEGIN SELECT RAISE(ABORT, 'unchanged'); END`);
	const next = { ...saved, pos: 6800 };
	store.save("a", next, saved);
	assert.deepEqual(store.load("a"), next);
	assert.equal(db.prepare("SELECT rate FROM jukebox WHERE selected=1").get()?.rate, 1);
	db.exec("PRAGMA query_only=ON");
	store.save("a", next, next);
	db.exec("PRAGMA query_only=OFF");
	store.clear("a");
	assert.equal(store.load("a"), undefined);
	assert.deepEqual(store.load("b"), b);
	db.exec("UPDATE jukebox SET selected=999");
	assert.equal(store.load("b"), undefined);
	db.exec("UPDATE jukebox SET tracks='broken'");
	assert.equal(store.load("b"), undefined);
});

test("a failed structural edit leaves live occurrences and revision unchanged for retry", () => {
	let writable = true;
	const { act, view } = fixture(() => writable);
	assert(act({ op: "replace", tracks: [item("A"), item("B")] }));
	const before = view();
	writable = false;
	for (const op of ["clear", "remove", "move", "replace", "append"] as const) {
		assert.equal(act({ op, index: 0, to: 1, tracks: [item("new")] }), false);
		assert.deepEqual(view(), before);
	}
	writable = true;
	assert(act({ op: "remove", index: 0 }));
	writable = false;
	assert.equal(act({ op: "remove", index: 0 }), false);
	assert.equal(view().queue.length, 1);
	writable = true;
	assert(act({ op: "clear" }));
	assert.equal(view().queue.length, 0);
});

test("Music refuses speed changes from managers, direct controls and agent proposals", () => {
	const { queue, act, view } = fixture();
	assert(act({ op: "replace", tracks: [item("Song")] }));
	const before = view();
	for (const rate of [0.5, 1, 2]) {
		const legacy = { op: "rate", rate };
		assert(checkValue(JukeAction, legacy));
		assert(checkValue(JukeProposal, legacy));
		assert.equal(act(legacy as unknown as JukeCommand), false);
		assert.equal(queue.shared(legacy as JukeAction, 0), false);
	}
	assert.deepEqual(view(), before);
});
