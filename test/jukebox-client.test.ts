import assert from "node:assert/strict";
import test from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { JukeView } from "../commands/jukebox.ts";
import type { Listener } from "../driver-contract.ts";
import { Pairings } from "../jukebox-client.ts";
import { Player } from "../player.ts";
import { Output } from "./fixture.ts";

const tracks = ["private-a", "private-b"].map((id) => ({ id, title: "Same", load: async () => new Blob() }));
const library = { name: "fixture", tracks };

function sessionView(queue: JukeView["queue"]): JukeView {
	return {
		lease: "test",
		seq: 0,
		epoch: 1,
		revision: 1,
		local: "buffering",
		admin: false,
		manage: false,
		allowViewers: false,
		queue,
		index: 0,
		rate: 1,
		playing: 0,
		joined: 1,
		pos: 1000,
		at: 0,
		barrier: "stop",
		guard: "read",
	};
}

test("sharing duplicate titles publishes no private identifiers and cannot pair a replaced occurrence", () => {
	const pairs = new Pairings();
	const rows = pairs.publish([tracks[0], tracks[1], tracks[0]], 10);
	assert.equal(new Set(rows.map((r) => r.key)).size, 3);
	assert.equal(JSON.stringify(rows).includes("private"), false);
	assert.equal(pairs.resolve(rows[1], library), tracks[1]);
	assert.equal(pairs.resolve({ ...rows[1], insertedAt: 12 }, library), undefined);
	assert.equal(pairs.resolve(rows[1], { ...library, tracks: tracks.map((t) => ({ ...t })) }), undefined);
	assert.equal(new Pairings().resolve(rows[0], library), undefined);
});

for (const audioFirst of [true, false])
	test(`session provider gates reads across ${audioFirst ? "audio" : "network"}-first gaps`, () => {
		const player = new Player();
		const session = "fixture" as SessionId;
		let active = false,
			released = false;
		const listener: Listener = {
			tab: "fixture",
			resumable: true,
			get active() {
				return active;
			},
			release() {
				released = true;
				active = false;
			},
			interrupt() {
				active = false;
			},
			rejected() {
				return true;
			},
			advance(view, _now, source) {
				active = true;
				assert(source.start(view.pos / 1000));
				return undefined;
			},
		};
		const output = Object.assign(new Output(), { listen: () => listener });
		const dispatch = output.dispatch.bind(output);
		output.dispatch = (c) => {
			if (c.type === "play" && output.state.phase === "buffering") output.report("paused");
			return dispatch(c);
		};
		player.bindPort("owner", () => output);
		player.connect("owner", { ...library, remembered: true }, 0);
		player.guard("approved");
		player.execute({ cmd: "replace", ids: tracks.map((t) => t.id) });
		const queue = player.pairs(session).publish(tracks, 0);
		const view = sessionView(queue);
		assert(player.join(session, view));
		const current = player.listener!;
		assert(!output.items);
		player.follow(current, view, 0);
		const old = output.snapshot().id;
		assert(old);
		if (audioFirst) output.report("buffering");
		player.transport(false);
		if (!audioFirst) output.report("buffering");
		player.transport(true);
		const next = { ...view, index: 1, epoch: 2 };
		player.follow(current, next, 0);
		assert.equal(output.snapshot().id, old);
		assert.equal(active, false);
		player.checked(player.epoch(), true);
		player.follow(current, next, 0);
		assert.notEqual(output.snapshot().id, old);
		assert.equal(player.listener, current);
		assert.equal(released, false);
		output.report("paused");
		assert.equal(released, true);
		player.follow(current, next, 0);
		assert.equal(player.listener, undefined);
		assert.equal(output.commands.filter((c) => c.type === "play").length, 2);
		assert.deepEqual(player.queue.entries, tracks);
	});

for (const outcome of ["ready", "denied", "unavailable"])
	test(`switch listening sessions: ${outcome}`, () => {
		const player = new Player();
		const a = "alpha" as SessionId,
			b = "bravo" as SessionId;
		const output = new Output();
		const effects: string[] = [];
		Object.assign(output, {
			listen() {
				assert(!output.items);
				if (effects.length && outcome === "unavailable") return;
				const listener: Listener = {
					tab: crypto.randomUUID(),
					resumable: true,
					active: false,
					interrupt() {},
					rejected() {
						return true;
					},
					release() {
						effects.push("released");
					},
					advance(view, _now, source) {
						if (view.guard === "lost") source.leave();
						else {
							Object.assign(this, { active: true });
							assert(source.start(view.pos / 1000));
							effects.push("started");
						}
						return undefined;
					},
				};
				return listener;
			},
		});
		player.bindPort("owner", () => output);
		player.connect("owner", library, 0);
		const first = { ...sessionView(player.pairs(a).publish([tracks[0]], 0)), pos: 5000 };
		const second = { ...first, lease: "b", pos: 2000, queue: player.pairs(b).publish([tracks[1]], 0) };
		assert(player.join(a, first));
		const old = player.listener!;
		player.follow(old, first, 0);
		assert.equal(player.join(b, second), false);
		assert.equal(player.join(a, first, old), false);
		assert.equal(player.join(b, { ...second, queue: first.queue }, old), false);
		assert.equal(player.join(b, { ...second, guard: "" }, old), false);
		assert.equal(player.join(b, { ...second, queue: [{ ...second.queue[0], duration: 2000 }] }, old), false);
		assert.equal(player.listener, old);
		assert.equal(output.state.position, 5);
		assert.deepEqual(effects, ["started"]);
		assert.equal(player.join(b, second, old), outcome !== "unavailable");
		assert.equal(output.state.phase, "idle");
		assert.deepEqual(effects, ["started", "released"]);
		const current = player.listener;
		player.follow(old, first, 0);
		player.leave(old);
		assert.equal(player.join(b, second, old), false);
		assert.equal(player.listener, current);
		if (current) player.follow(current, { ...second, guard: outcome === "denied" ? "lost" : "read" }, 0);
		if (outcome === "ready") {
			assert.equal(player.listener?.session, b);
			assert.equal(output.state.position, 2);
			assert.deepEqual(effects, ["started", "released", "started"]);
		} else {
			assert.equal(player.listener, undefined);
			assert.match(player.jukeboxError, /Play here/);
			assert.equal(output.commands.filter((c) => c.type === "play").length, 1);
		}
	});
