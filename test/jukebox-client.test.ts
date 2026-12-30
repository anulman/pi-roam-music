import assert from "node:assert/strict";
import test from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { JukeView } from "../commands/jukebox.ts";
import type { Driver, Listener } from "../driver-contract.ts";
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

for (const outcome of [
	"ready",
	"denied",
	"route",
	"invalid",
	"cancel",
	"changed",
	"lost",
	"paused",
	"late",
	"unavailable",
])
	test(`session switch: ${outcome}`, async () => {
		const player = new Player();
		const a = "alpha" as SessionId,
			b = "bravo" as SessionId;
		let reads = 0;
		const secondTrack = {
			...tracks[1],
			load: async () => {
				reads++;
				return new Blob(outcome === "invalid" ? [] : ["b"]);
			},
		};
		const output = new Output();
		const dispatch = output.dispatch.bind(output);
		output.dispatch = (c) => {
			if (c.type === "play" && outcome === "late" && output.items) {
				output.commands.push(c);
				output.items = c.selection;
				output.report("loading");
				return true;
			}
			return dispatch(c);
		};
		const listen: NonNullable<Driver["listen"]> = (_view, prior) => {
			if (prior && outcome === "unavailable") return;
			let active = false;
			return {
				tab: crypto.randomUUID(),
				resumable: true,
				get active() {
					return active;
				},
				interrupt() {
					active = false;
				},
				rejected() {
					return true;
				},
				release() {
					active = false;
				},
				advance(view, _now, source) {
					if (active) {
						if (output.state.phase === "error") source.leave("Playback failed.");
						return;
					}
					prior?.release();
					active = true;
					assert(source.start(view.pos / 1000));
				},
			};
		};
		player.bindPort("owner", () => Object.assign(output, { listen }));
		player.connect("owner", { ...library, tracks: [tracks[0], secondTrack] }, 0);
		const first = { ...sessionView(player.pairs(a).publish([tracks[0]], 0)), pos: 5000 };
		const second = { ...first, lease: "b", pos: 2000, queue: player.pairs(b).publish([secondTrack], 0) };
		assert(player.join(a, first));
		const old = player.listener!;
		player.follow(old, first, 0);
		assert.equal(player.join(b, second), false);
		assert.equal(player.join(a, first, old), false);
		assert.equal(player.join(b, { ...second, queue: first.queue }, old), false);
		assert.equal(player.join(b, { ...second, guard: "" }, old), false);
		assert.equal(player.join(b, { ...second, queue: [{ ...second.queue[0], duration: 2000 }] }, old), false);
		assert.equal(reads, 0);
		assert.equal(player.join(b, second, old), outcome !== "unavailable");
		assert.equal(player.listener, old);
		assert.equal(output.state.position, 5);
		const candidate = player.candidate;
		if (candidate) {
			player.follow(candidate, outcome === "denied" ? { ...second, guard: "lost" } : second, 0);
			if (outcome === "paused") output.report("paused");
			if (outcome === "cancel") player.leave(candidate);
			if (outcome === "route") output.state.route = "range";
			if (outcome === "lost") player.transport(false);
			await new Promise((resolve) => setImmediate(resolve));
			player.follow(candidate, outcome === "changed" ? { ...second, epoch: 9 } : second, 0);
			assert.equal(reads, outcome === "denied" ? 0 : 1);
		}
		assert.equal(player.candidate, undefined);
		if (outcome === "ready" || outcome === "late") {
			player.follow(old, first, 0);
			player.leave(old);
			assert.equal(player.listener, candidate);
			assert.equal(player.join(b, second, old), false);
			assert.equal(output.commands.filter((c) => c.type === "stop").length, 0);
			if (outcome === "late") {
				output.report("error");
				player.follow(candidate!, second, 0);
				assert.equal(player.listener, undefined);
				const cue = player.resumeCue!;
				assert(cue);
				assert(player.canReturn(cue, first));
				assert(!player.canReturn(cue, { ...first, barrier: "stopped" }));
				assert(!player.canReturn(cue, { ...first, guard: "changed" }));
				assert.equal(output.commands.filter((c) => c.type === "play").length, 2);
			} else {
				assert.equal(output.state.position, 2);
				assert(!player.resumeCue);
			}
		} else {
			assert.equal(output.commands.filter((c) => c.type === "play").length, 1);
			assert.equal(player.listener, outcome === "paused" ? undefined : old);
			assert(!player.resumeCue);
		}
		player.disconnect();
	});
