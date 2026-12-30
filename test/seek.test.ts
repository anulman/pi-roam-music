import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Room } from "../commands/jukebox-server.ts";
import { SessionStore } from "../commands/session-store.ts";
import type { SessionTransport } from "../commands/transport.ts";

test("seeks publish immediately but save the latest room position once per second", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
	let time = 0;
	t.mock.method(performance, "now", () => time);
	const db = new DatabaseSync(":memory:");
	const store = new SessionStore(db, (id) => id);
	const row = { key: crypto.randomUUID(), title: "test", duration: 300000, insertedAt: 1 };
	store.save("a", { queue: [row], index: 0, pos: 0 });
	const writes = () => db.prepare("SELECT total_changes() AS count").get()?.count;
	let pos = 0,
		epoch = 0;
	const audio: SessionTransport = {
		get epoch() {
			return epoch;
		},
		open: () => ({ lease: crypto.randomUUID(), seq: 0, local: "paused" }),
		close: () => {},
		view: () => {
			throw Error("unused");
		},
		snapshot: () => ({ pos, rate: 1, playing: false }),
		delay: () => undefined,
		advance: () => false,
		change: () => true,
		shared(action) {
			epoch++;
			if (action.op === "seek") pos = action.pos!;
			if (action.op === "reset") pos = 0;
			return true;
		},
		report: () => false,
		dispose: () => {},
	};
	const room = new Room("a", { open: () => audio }, store, true);
	t.after(() => {
		room.close(false);
		db.close();
	});
	let events = 0;
	room.listeners.add(() => events++);
	const seek = (pos: number) => assert(room.run((t) => room.queue.shared({ op: "seek", pos }, t)));
	for (let i = 1; i <= 500; i++) seek(i);
	assert.equal(events, 500);
	assert.equal(pos, 500);
	assert.equal(store.load("a")?.pos, 1);
	assert.equal(writes(), 2);
	time = 1000;
	t.mock.timers.tick(1000);
	assert.equal(store.load("a")?.pos, 500);
	assert.equal(writes(), 3);
	seek(700);
	assert(room.run((t) => room.queue.shared({ op: "stop" }, t)));
	assert.equal(store.load("a")?.pos, 700);
	seek(800);
	assert(room.run((t) => room.queue.shared({ op: "reset" }, t)));
	assert.equal(store.load("a")?.pos, 0);
	time = 2000;
	t.mock.timers.tick(1000);
	assert.equal(store.load("a")?.pos, 0);
	seek(900);
	seek(1000);
	room.close(true);
	assert.equal(store.load("a")?.pos, 1000);
	store.clear("a");
	time = 5000;
	t.mock.timers.tick(3000);
	assert.equal(store.load("a"), undefined);
});
