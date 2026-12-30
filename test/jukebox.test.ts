import assert from "node:assert/strict";
import test from "node:test";
import type { JukeCommand } from "../commands/jukebox.ts";
import { SessionQueue } from "../commands/session-queue.ts";
import type { SessionTransport } from "../commands/transport.ts";

const item = (title: string) => ({ key: crypto.randomUUID(), title, duration: 0 });
function fixture() {
	const rights = { admin: false, manage: true, guard: crypto.randomUUID() };
	const audio: SessionTransport = {
		epoch: 0,
		open: () => ({ lease: crypto.randomUUID(), seq: 0, local: "paused" }),
		close: (p) => {
			p.lease = "";
		},
		view: (p) => ({ ...p, epoch: 0, barrier: "", pos: 0, at: 0, rate: 1, playing: 0, joined: 0 }),
		delay: () => undefined,
		advance: () => false,
		change: () => true,
		shared: () => true,
		report: () => true,
		dispose: () => {},
	};
	const queue = new SessionQueue("a", { open: () => audio }, true);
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
	return { page, view, act, close: () => audio.close(page, 0) };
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
	for (const op of ["next", "stop", "clear", "reset", "rate", "seek", "select", "replace"] as const)
		assert.equal(act({ op, index: 1, tracks: [item("Third")], rate: 1.5, pos: 5 }, false), false);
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
