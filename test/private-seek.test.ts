import assert from "node:assert/strict";
import test from "node:test";
import { checkValue, type PersonId, type SessionId } from "@earendil-works/pi-roam/v1";
import { Command, PlayerTool } from "../commands/contract.ts";
import { destination, parseSeek } from "../commands/seek.ts";
import { Action } from "../origin.ts";
import { stamp } from "../origin-web.ts";
import { Player } from "../player.ts";
import { identify, type SavedQueue } from "../queue-memory.ts";
import { bind } from "./fixture.ts";

const to = parseSeek("to", "2:15")!;
const forward = parseSeek("forward", "a minute and a half")!;
const backward = parseSeek("backward", "30 seconds")!;
test("timed transport belongs only to the private tool, not the granted receiver", () => {
	const args = { cmd: "seek", direction: "to", time: "2:15" };
	assert(!checkValue(PlayerTool, args));
	assert(checkValue(Command, args));
	assert.deepEqual(to, { seek: "to", seconds: 135 });
	assert(!checkValue(Action, to));
	assert.deepEqual(forward, { seek: "forward", seconds: 90 });
	assert.deepEqual(backward, { seek: "backward", seconds: 30 });
	assert.deepEqual(parseSeek("forward", "90s"), forward);
	assert.equal(parseSeek("to", "1:02:03")?.seconds, 3723);
	assert.equal(parseSeek("to", "0:00")?.seconds, 0);
	for (const time of [
		undefined,
		"",
		"30",
		"2:5",
		"2:60",
		"1:65:01",
		"2:15 next",
		"-3s",
		"1e3s",
		"1.3s",
		"999999999999999999m",
		"NaNs",
		"0s",
	])
		assert.equal(parseSeek("forward", time), undefined, time);
	for (const seconds of [-1, Infinity, NaN, 0.5])
		assert.equal(destination({ ...forward, seconds }, 10, 250), undefined);
});

const saved = { items: ["A", "B", "A", "B"], cue: 2, seconds: 36 };
function fixture(initial: SavedQueue = saved) {
	const player = new Player();
	const out = bind(player);
	const writes: SavedQueue[] = [];
	const tracks = ["A", "B"].map((id) => {
		const track = { id, title: "duplicate", load: async () => assert.fail("must not read media") };
		identify(track, id);
		return track;
	});
	player.connect("owner", { name: "fixture", remembered: true, tracks }, 0, {
		initial,
		write: async (value) => {
			writes.push(value);
			return true;
		},
	});
	const page = crypto.randomUUID();
	let valid = true;
	const device = { attachment: crypto.randomUUID(), valid: () => valid };
	const take = () => stamp(player, "owner" as PersonId, "session" as SessionId, page, device, () => undefined);
	return {
		player,
		out,
		take,
		writes,
		detach: () => {
			valid = false;
		},
	};
}
for (const phase of ["playing", "paused"] as const)
	test(`seek ${phase} at delivery, not capture, never starts or changes occurrence`, () => {
		const { player, out, take } = fixture();
		player.play();
		if (phase === "paused") player.pause();
		const pending = take()!;
		const id = out.state.id;
		const start = out.commands.length;
		if (phase === "playing") out.report("playing", 40.25);
		assert(pending.apply(forward));
		assert(!pending.apply(forward));
		assert.equal(player.position, phase === "playing" ? 130.25 : 126);
		assert(take()?.apply(to));
		assert.equal(player.position, 135);
		assert(take()?.apply(backward));
		assert.equal(player.position, 105);
		assert(!take()?.apply({ ...to, seconds: 250 }));
		assert(!take()?.apply({ ...forward, seconds: 150 }));
		assert(take()?.apply({ ...backward, seconds: 120 }));
		assert.equal(player.position, 0);
		assert.equal(player.queue.current, 2);
		assert.equal(out.state.id, id);
		assert.equal(player.phase, phase);
		assert.deepEqual(
			out.commands.slice(start).map((c) => c.type),
			Array(4).fill("seek"),
		);
	});
test("fresh paused restore edits just the exact saved revision's offset, even without an active driver item or prior Play", async () => {
	const seed = fixture();
	seed.player.play();
	seed.player.pause();
	await new Promise((r) => setImmediate(r));
	const record = seed.writes.at(-1)!;
	assert.equal(record.seekDuration, 250);
	const { player, out, take, writes } = fixture(record);
	const before = out.commands.length;
	const stale = take()!;
	assert(take()?.apply(forward));
	assert(!stale.apply(backward));
	assert.equal(player.position, 126);
	assert(take()?.apply(to));
	assert(take()?.apply(backward));
	assert(!take()?.apply({ ...to, seconds: 250 }));
	assert.equal(player.position, 105);
	assert.equal(player.phase, "paused");
	assert.equal(out.commands.length, before);
	await new Promise((r) => setImmediate(r));
	assert.equal(writes.at(-1)?.seconds, 105);
	assert.equal(writes.at(-1)?.cue, 2);
	assert(take()?.apply("resume"));
	assert.equal(out.state.position, 105);
});
test("unknown duration, unseekable and invalid clocks never move or load", () => {
	for (const seekDuration of [undefined, 0, -1, NaN, Infinity, 36]) {
		const { take, out } = fixture({ ...saved, seekDuration });
		const before = out.commands.length;
		assert(!take()?.apply(to));
		assert.equal(out.commands.length, before);
	}
	const { player, take, out } = fixture();
	player.play();
	const current = out.state;
	const before = out.commands.length;
	for (const changes of [
		{ seekable: false },
		{ duration: 0 },
		{ duration: Infinity },
		{ duration: NaN },
		{ position: -1 },
		{ position: Infinity },
		{ position: 250 },
	]) {
		out.state = { ...current, ...changes };
		assert(!take()?.apply(backward));
	}
	assert.equal(out.commands.length, before);
});
for (const change of ["device", "stop", "scrub", "native", "duplicate", "pause", "reconnect"] as const)
	test(`stale seek: ${change}`, () => {
		const { player, out, take, detach } = fixture();
		player.play();
		const pending = take()!;
		switch (change) {
			case "device":
				detach();
				break;
			case "stop":
				out.dispatch({ type: "stop" });
				break;
			case "scrub":
				assert(player.seek(18, player.seekToken));
				break;
			case "native":
				out.dispatchEvent(new Event("seeking"));
				break;
			case "duplicate":
				player.select(0);
				player.select(2);
				break;
			case "pause":
				player.pause();
				break;
			case "reconnect":
				player.transport(false);
				player.transport(true);
				break;
		}
		const before = out.commands.length;
		assert(!pending.apply(forward));
		assert.equal(out.commands.length, before);
	});
