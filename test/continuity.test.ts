import assert from "node:assert/strict";
import test from "node:test";
import type { Driver } from "../driver-contract.ts";
import { Player } from "../player.ts";
import { Output } from "./fixture.ts";

class Port extends Output {
	listeners = new Set<() => void>();
	continuity: NonNullable<Driver["continuity"]> = {
		state: "live",
		subscribe: (fn) => {
			this.listeners.add(fn);
			return () => this.listeners.delete(fn);
		},
	};
	reportLink(state: "live" | "held" | "closed") {
		this.continuity = { ...this.continuity, state };
		for (const fn of this.listeners) fn();
	}
}
function setup(agent = true) {
	const player = new Player(),
		out = new Port();
	const read = Promise.withResolvers<Uint8Array<ArrayBuffer>>();
	const calls: AbortSignal[] = [];
	player.bindPort("owner", () => out);
	player.connect(
		"owner",
		{
			name: "test",
			remembered: true,
			tracks: [
				{
					id: "a",
					title: "a",
					file: {
						size: 4,
						read: async (_start, _length, signal) => {
							calls.push(signal);
							return read.promise;
						},
					},
				},
			],
		},
		0,
	);
	player.guard("current");
	player.confirmAccess(player.epoch(), out);
	player.execute({ cmd: "replace", ids: ["a", "a", "a"] });
	assert(player.select(1, agent));
	out.report("suspended", 78);
	return { player, out, items: out.items!, calls, read };
}
const signal = new AbortController().signal;

test("hold cancels every occurrence, including reads that complete after fresh proof", async () => {
	const { player, out, items, calls, read } = setup();
	const pending = Object.values(items).map((item) => item.read(0, 1, signal));
	out.reportLink("held");
	assert(calls.every((call) => call.aborted));
	for (const item of Object.values(items)) await assert.rejects(item.read(0, 1, signal), { name: "AbortError" });
	assert.equal(calls.length, 3);
	assert.equal(player.select(0), false);
	assert.deepEqual(JSON.parse(player.control({ cmd: "play" })), { error: "unavailable" });
	player.transport(true);
	player.checked(player.epoch(), true);
	out.reportLink("live");
	assert.equal(items.current.available!(), false);
	player.confirmAccess(player.epoch(), out);
	assert.equal(items.current.available!(), true);
	read.resolve(Uint8Array.of(1));
	for (const task of pending) await assert.rejects(task, { name: "AbortError" });
	assert.deepEqual(await items.current.read(0, 1, signal), Uint8Array.of(1));
	assert.equal(player.position, 78);
	assert.equal(player.queue.current, 1);
	assert.equal(out.commands.filter((cmd) => cmd.type === "play").length, 1);
});

test("grant loss revokes only agent starts; an old proof cannot unlock a newer gap", () => {
	for (const agent of [true, false]) {
		const { player, out, items } = setup(agent);
		player.transport(false);
		const prior = player.epoch();
		player.transport(true);
		player.transport(false);
		player.transport(true);
		player.checked(prior, true);
		player.confirmAccess(prior, out);
		assert.equal(items.current.available!(), false);
		player.revokeAccess();
		player.checked(player.epoch(), true);
		assert.equal(items.current.available!(), !agent);
		assert.equal(!!out.items, !agent);
		out.reportLink("closed");
		assert.equal(items.current.available!(), false);
		assert.equal(out.listeners.size, 0);
	}
});

test("failed library proof retires even a local selection and late success cannot recover it", () => {
	const { player, out, items } = setup(false);
	player.transport(false);
	player.transport(true);
	player.checked(player.epoch(), false);
	player.checked(player.epoch(), true);
	assert.equal(items.current.available!(), false);
	assert.equal(out.items, undefined);
});

test("a different grant revokes a pending delegated selection even after the source recovers", () => {
	const { player, out, items } = setup();
	player.transport(false);
	player.transport(true);
	player.checked(player.epoch(), true);
	player.confirmAccess(player.epoch(), {});
	assert.equal(items.current.available!(), false);
	assert.equal(out.items, undefined);
	assert.equal(player.queue.current, 1);
});
