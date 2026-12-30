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
		const view: JukeView = {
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
