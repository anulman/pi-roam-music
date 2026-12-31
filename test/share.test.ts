import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { type Demand, sharePage as page, type Transfer } from "../commands/jukebox.ts";
import { Shares } from "../commands/share.ts";

function fixture(t: TestContext, size = 2 ** 34 + 5) {
	const pool = new Shares();
	const session = "main" as SessionId;
	const recording = {
		key: crypto.randomUUID(),
		insertedAt: 1,
		guard: crypto.randomUUID(),
		revision: 1,
		nonce: crypto.randomUUID(),
		size,
		type: "audio/x-wav",
	};
	let demand: Demand[] = [],
		released = 0;
	const owner = {
		person: "owner",
		signIn: "sender",
		incarnation: "tab",
		valid: () => true,
		release: () => released++,
		demand: (pages: Demand[]) => {
			demand = pages;
		},
	};
	const start = (where = session) => pool.start(where, recording, owner, () => {});
	const id = start();
	const source = pool.sources.get(session)!;
	const request = (start = 0, count = 4): Transfer => ({ id, start, count, write: false });
	const issue = (request: Transfer, login = "sender", tab = "tab") =>
		pool.issue(source, request, login, recording.guard, tab);
	const read = (start: number, count = 4, signal = new AbortController().signal) =>
		source.read(request(start, count), () => pool.sources.get(session) === source, signal);
	const send = async (d: Demand, value: number) => {
		const input = { ...d, write: true };
		const ticket = pool.take(issue(input), "sender");
		assert.ok(ticket && ticket !== "busy");
		try {
			return await source.receive(
				ticket,
				(async function* () {
					yield new Uint8Array(d.count).fill(value);
				})(),
				() => true,
			);
		} finally {
			pool.running.delete(ticket);
		}
	};
	t.after(() => {
		for (const s of pool.sources.values()) pool.end(s);
	});
	return {
		id,
		pool,
		source,
		released: () => released,
		session,
		demand: () => demand,
		request,
		issue,
		read,
		send,
		start,
	};
}

test("unaligned and distant reads coalesce; cancellation keeps another waiter and evicted pages can be requested again", async (t) => {
	const f = fixture(t);
	assert.deepEqual(f.demand(), []);
	const stop = new AbortController();
	const first = f.read(page - 2),
		second = f.read(page - 1, 4, stop.signal);
	assert.deepEqual(
		f.demand().map((x) => x.start),
		[0, page],
	);
	stop.abort();
	assert.equal(await second, undefined);
	const [left, right] = f.demand();
	assert.ok(await f.send(left, 1));
	for (let i = 2; i < 13; i++) {
		const read = f.read(i * page);
		assert.ok(await f.send(f.demand().find((d) => d.start === i * page)!, i));
		assert.deepEqual(await read, new Uint8Array(4).fill(i));
	}
	assert.equal(f.source.cache.size, 8);
	assert.ok(await f.send(right, 2));
	assert.deepEqual(await first, Uint8Array.of(1, 1, 2, 2));
	const revisit = f.read(0);
	assert.notEqual(f.demand()[0].request, left.request);
	assert.equal(f.issue({ ...left, write: true }), "");
	assert.ok(await f.send(f.demand()[0], 1));
	await revisit;
	const tail = f.read(2 ** 34, 5);
	assert.equal(f.demand()[0].count, 5);
	assert.ok(await f.send(f.demand()[0], 9));
	assert.deepEqual(await tail, new Uint8Array(5).fill(9));
});

test("a sender can reply when all GET and ticket slots are full, but a copied path or a different tab cannot write", async (t) => {
	const f = fixture(t);
	const read = f.read(0);
	for (let i = 0; i < 32; i++) {
		const login = i < 4 ? "sender" : `reader${Math.floor(i / 4)}`;
		const token = f.issue(f.request(), login);
		assert.ok(token);
		assert.equal(f.pool.take(token, "other"), undefined);
		const entry = f.pool.take(token, login);
		assert.ok(entry && entry !== "busy");
		assert.equal(f.pool.take(token, login), undefined);
	}
	assert.equal(f.pool.take(f.issue(f.request()), "sender"), "busy");
	for (let i = 0; i < 64; i++) assert.ok(f.issue(f.request(), `extra${i}`));
	assert.equal(f.issue(f.request()), "");
	const put = { ...f.demand()[0], write: true };
	assert.equal(f.issue(put, "sender", "twin"), "");
	assert.equal(f.issue(put, "other"), "");
	assert.ok(await f.send(put, 6));
	assert.deepEqual(await read, new Uint8Array(4).fill(6));
});

test("four pages can wait before backpressure; only the last cancellation drops a pending upload", async (t) => {
	const f = fixture(t);
	const ac = new AbortController();
	const reads = [0, 1, 2, 3].map((i) => f.read(i * page, 1, ac.signal));
	assert.equal(await f.read(4 * page), "busy");
	const demand = f.demand()[0];
	const pending = Promise.withResolvers<void>();
	const upload = f.source.receive(
		{ ...demand, write: true },
		(async function* () {
			await pending.promise;
			yield new Uint8Array(page);
		})(),
		() => true,
	);
	ac.abort();
	assert.equal(await upload, false);
	pending.resolve();
	await Promise.all(reads);
	assert.deepEqual(f.demand(), []);
	assert.equal(f.source.cache.size, 0);
	assert.equal(f.issue({ ...demand, write: true }), "");
});

test("one reader timing out leaves the next reader and share intact; absolute expiry clears cache, response and credentials", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
	const f = fixture(t);
	const first = f.read(0);
	t.mock.timers.tick(8000);
	const second = f.read(0);
	t.mock.timers.tick(7000);
	assert.equal(await first, undefined);
	assert.ok(await f.send(f.demand()[0], 4));
	assert.deepEqual(await second, new Uint8Array(4).fill(4));
	t.mock.timers.tick(30 * 60000 - 15001);
	const end = f.read(page),
		token = f.issue(f.request());
	assert.ok(token);
	t.mock.timers.tick(1);
	assert.equal(await end, undefined);
	assert.equal(f.pool.take(token, "sender"), undefined);
	assert.equal(f.source.cache.size, 0);
	assert.equal(f.released(), 1);
	assert.equal(f.pool.sources.size, 0);
});

test("one share per session and eight sessions, never evict an active recording for a new one", (t) => {
	const f = fixture(t);
	assert.equal(f.start(), "busy");
	for (let i = 1; i < 8; i++) assert.equal(f.start(String(i) as SessionId).length, 36);
	const next = "next" as SessionId;
	assert.equal(f.start(next), "capacity");
	assert.equal(f.pool.sources.get(f.session)?.id, f.id);
	f.pool.end(f.source);
	f.pool.end(f.source);
	assert.equal(f.released(), 1);
	assert.notEqual(f.start(), f.id);
	assert.equal(f.pool.sources.size, 8);
});
