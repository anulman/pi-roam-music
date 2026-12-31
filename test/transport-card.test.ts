import assert from "node:assert/strict";
import test from "node:test";
import type { PersonId, SessionId } from "@earendil-works/pi-roam/v1";
import { stamp } from "../origin-web.ts";
import { Player } from "../player.ts";
import { identify } from "../queue-memory.ts";
import { bind } from "./fixture.ts";

const session = "local" as SessionId;
function setup() {
	const player = new Player();
	const out = bind(player);
	const tracks = ["red", "blue"].map((id) => ({ id, title: id, load: async () => new Blob() }));
	player.connect("owner", { name: "demo", tracks }, 0);
	player.execute({ cmd: "replace", ids: ["red", "blue"] });
	return { player, out, cue: () => player.localCue("owner", session) };
}
test("one local action cannot search, edit, pick a track or act for another person", () => {
	const { player, out, cue } = setup();
	assert.equal(cue(), undefined);
	player.queue.cue(0);
	assert(cue());
	assert(player.localAction("owner", session, cue()!, "resume"));
	const current = cue();
	assert(current);
	for (const cmd of ["search", "replace", "clear", "start", "play", "resume"] as const)
		assert(!player.localAction("owner", session, current, cmd as never));
	assert(!player.localAction("other", session, current, "pause"));
	assert.deepEqual(
		player.queue.entries.map((t) => t.id),
		["red", "blue"],
	);
	assert.equal(out.state.phase, "playing");
	assert(player.localAction("owner", session, current, "talk"));
	assert.equal(player.phase, "talking");
	assert.equal(out.state.phase, "paused");
	assert(!player.localAction("owner", session, current, "resume"));
	assert(player.localAction("owner", session, cue()!, "resume"));
	assert.equal(out.state.phase, "playing");
	assert(!player.localAction("owner", session, current, "next"));
	assert(!player.localAction("owner", session, cue()!, "next"));
	assert(player.localAction("owner", session, cue()!, "next", true));
	assert.equal(player.track?.title, "blue");
	assert(!player.localAction("owner", session, cue()!, "next"));
	assert(!player.localAction("owner", session, cue()!, "previous"));
	assert(player.localAction("owner", session, cue()!, "previous", true));
	assert.equal(player.track?.title, "red");
});
for (const agent of [true, false])
	test(`trusted resume preserves ${agent ? "granted" : "manual"} revocation scope`, () => {
		const { player, out, cue } = setup();
		if (agent) player.control({ cmd: "play" });
		else player.play();
		player.pause();
		assert(player.localAction("owner", session, cue()!, "resume"));
		assert.equal(out.state.phase, "playing");
		player.revokeAccess();
		assert.equal(out.snapshot().phase, agent ? "idle" : "playing");
	});
for (const op of [
	"reconnect",
	"replace",
	"stop",
	"disconnect",
	"skip",
	"library",
	"permission",
	"pause",
	"lost",
] as const)
	test(`stale resume after ${op} never plays`, () => {
		const { player, out, cue } = setup();
		player.play();
		player.pause();
		const prior = cue();
		assert(prior);
		switch (op) {
			case "reconnect":
				player.transport(false);
				player.transport(true);
				break;
			case "replace":
				player.execute({ cmd: "replace", ids: ["blue", "red"] });
				break;
			case "stop":
				out.dispatch({ type: "stop" });
				break;
			case "disconnect":
				player.disconnect();
				break;
			case "skip":
				player.execute({ cmd: "next" });
				break;
			case "library":
				player.execute({ cmd: "append", ids: ["red"] });
				break;
			case "permission":
				player.guard("rotated");
				break;
			case "pause":
				player.pause();
				break;
			case "lost":
				out.live.abort();
				break;
		}
		const before = out.commands.length;
		assert.equal(player.localAction("owner", session, prior, "resume"), false);
		assert.equal(out.commands.length, before);
	});

for (const change of ["attachment", "grant", "revoke", "seek", "stop", "restart", "change-back", "ok"] as const)
	test(`one-use origin stamp: ${change}`, () => {
		const { player, out } = setup();
		player.play();
		player.pause();
		const page = crypto.randomUUID();
		let valid = true;
		let grant: string | undefined = crypto.randomUUID();
		const pending = stamp(
			player,
			"owner" as PersonId,
			session,
			page,
			{ attachment: crypto.randomUUID(), valid: () => valid },
			() => grant,
		);
		assert(pending);
		assert.deepEqual(Object.keys(pending.hint).sort(), ["attachment", "grant", "nonce", "page"]);
		if (change === "attachment") valid = false;
		if (change === "revoke") player.revokeAccess();
		if (change === "grant") grant = undefined;
		if (change === "seek") player.seek(42, player.seekToken);
		if (change === "stop") out.dispatch({ type: "stop" });
		if (change === "restart") {
			player.play();
			player.pause();
		}
		if (change === "change-back") {
			out.report("loading");
			out.report("paused");
		}
		const before = out.commands.length;
		assert.equal(pending.apply("resume"), change === "ok");
		if (change !== "ok") assert.equal(out.commands.length, before);
		valid = true;
		grant = pending.hint.grant;
		assert(!pending.apply("resume"));
	});

test("a stamp with no library grant controls only the same playing cue, not selection", () => {
	const { player, out } = setup();
	const person = "owner" as PersonId;
	const device = { attachment: crypto.randomUUID(), valid: () => true };
	const page = crypto.randomUUID();
	const take = () => stamp(player, person, session, page, device, () => undefined);
	assert(!take());
	player.play();
	const rejected = take();
	assert(rejected);
	assert(!rejected.apply("next"));
	assert(!rejected.apply("pause"));
	assert(take()?.apply("talk"));
	assert.equal(player.phase, "talking");
	assert(take()?.apply("resume"));
	assert.equal(out.state.phase, "playing");
	assert.equal(player.track?.id, "red");
	const before = take();
	player.transport(false);
	player.transport(true);
	assert(!before?.apply("pause"));
});

test("expiry on either clock prevents a late delivery", (t) => {
	const { player, out } = setup();
	player.play();
	const take = () =>
		stamp(
			player,
			"owner" as PersonId,
			session,
			crypto.randomUUID(),
			{ attachment: crypto.randomUUID(), valid: () => true },
			() => undefined,
		);
	const wall = take();
	assert(wall);
	const later = Date.now() + 16000;
	t.mock.method(Date, "now", () => later);
	assert(!wall.apply("pause"));
	const steady = take();
	assert(steady);
	const elapsed = performance.now() + 16000;
	t.mock.method(performance, "now", () => elapsed);
	assert(!steady.apply("pause"));
	assert.equal(out.state.phase, "playing");
});

test("lifecycle checkpoints neither start a cue nor replay a fresh command", () => {
	const { player, out } = setup();
	const person = "owner" as PersonId;
	const page = crypto.randomUUID();
	const device = { attachment: crypto.randomUUID(), valid: () => true };
	const capture = () => stamp(player, person, session, page, device, () => undefined);
	player.lifecycle();
	assert(!capture());
	player.play();
	player.pause();
	const pending = capture();
	assert(pending);
	player.lifecycle();
	assert.equal(out.state.phase, "paused");
	assert(pending.apply("resume"));
	const before = out.commands.length;
	player.lifecycle();
	assert(!pending.apply("resume"));
	assert.equal(out.commands.length, before);
	const stale = capture();
	assert(stale);
	player.transport(false);
	player.lifecycle();
	player.transport(true);
	assert(!stale.apply("pause"));
	assert.equal(out.state.phase, "playing");
});

function restored(cue = 2) {
	const player = new Player();
	const out = bind(player);
	const tracks = ["red", "blue"].map((id) => ({ id, title: id, load: async () => new Blob() }));
	for (const track of tracks) identify(track, track.id);
	player.guard("source");
	player.connect("owner", { name: "test", tracks, remembered: true }, 0, {
		initial: { items: ["red", "blue", "red", "gone"], cue, seconds: 36 },
		write: async () => true,
	});
	const page = crypto.randomUUID();
	const device = { attachment: crypto.randomUUID(), valid: () => true };
	const capture = () => stamp(player, "owner" as PersonId, session, page, device, () => undefined);
	const plays = () => out.commands.filter((command) => command.type === "play");
	return { player, out, capture, plays };
}

test("fresh ungranted resume opens only the restored occurrence at its saved offset", () => {
	const { player, out, capture, plays } = restored();
	assert.equal(player.phase, "paused");
	assert.equal(out.state.phase, "idle");
	const stale = capture();
	assert(stale);
	player.transport(false);
	player.transport(true);
	assert(!capture());
	player.checked(player.epoch(), true);
	assert(!stale.apply("resume"));
	const pending = capture();
	assert(pending);
	assert.deepEqual(Object.keys(pending.hint).sort(), ["attachment", "nonce", "page"]);
	assert.equal(plays().length, 0);
	assert(pending.apply("resume"));
	assert(!pending.apply("resume"));
	assert.equal(plays().length, 1);
	assert.equal(plays()[0].offset, 36);
	assert.equal(plays()[0].explicitRequest, true);
	assert.equal(out.items?.current.title, "red");
	assert.equal(out.items?.previous?.title, "blue");
	assert.equal(player.queue.current, 2);
	assert.equal(player.position, 36);
});

test("a missing or unselected restored cue cannot fall back to the first row", () => {
	for (const index of [-1, 3]) {
		const { player, capture, plays } = restored(index);
		assert.equal(player.queue.entries.length, 3);
		assert(!capture());
		assert.equal(plays().length, 0);
	}
});

test("ungranted skips and stale duplicate occurrences cannot change playback", () => {
	const { player, capture, plays } = restored();
	const cue = player.localCue("owner", session);
	assert(cue);
	for (const action of ["next", "previous", "talk", "pause"] as const)
		assert(!player.localAction("owner", session, cue, action));
	const pending = capture();
	assert(pending);
	player.queue.cue(0);
	player.queue.cue(2);
	assert(!pending.apply("resume"));
	player.transport(false);
	player.transport(true);
	player.checked(player.epoch(), false);
	assert(!capture());
	assert.equal(plays().length, 0);
});

test("a paused skip to an unplayed occurrence can resume without another selection", () => {
	const { player, cue, out } = setup();
	player.play();
	player.pause();
	assert(player.localAction("owner", session, cue()!, "next", true));
	assert.equal(player.phase, "paused");
	const id = out.state.id;
	assert(id);
	assert(player.localAction("owner", session, cue()!, "resume"));
	assert.equal(out.state.id, id);
	assert.equal(out.state.phase, "playing");
	assert.equal(player.queue.current, 1);
});

test("a current grant can skip repeatedly while paused without starting music", () => {
	const { player, plays } = restored();
	const page = crypto.randomUUID();
	const device = { attachment: crypto.randomUUID(), valid: () => true };
	let grant: string | undefined = crypto.randomUUID();
	const capture = () => stamp(player, "owner" as PersonId, session, page, device, () => grant);
	assert(capture()?.apply("previous"));
	assert.equal(player.queue.current, 1);
	assert(capture()?.apply("previous"));
	assert.equal(player.queue.current, 0);
	assert(!capture()?.apply("previous"));
	assert(capture()?.apply("next"));
	const stale = capture();
	grant = undefined;
	assert(stale && !stale.apply("next"));
	assert(!capture()?.apply("next"));
	assert.equal(player.queue.current, 1);
	assert.equal(player.phase, "paused");
	assert.equal(plays().length, 0);
});

test("failed remembered proof does not follow a disconnected library to a new source", () => {
	const { player, capture, plays } = restored();
	player.transport(false);
	player.transport(true);
	player.checked(player.epoch(), false);
	assert(!capture());
	player.disconnect();
	const track = { id: "new", title: "new", load: async () => new Blob() };
	player.connect("owner", { name: "local", tracks: [track] }, player.generation);
	player.execute({ cmd: "replace", ids: [track.id] });
	assert(!capture());
	player.queue.cue(0);
	assert.equal(plays().length, 0);
	assert(capture()?.apply("resume"));
	assert.equal(plays().length, 1);
});
