import assert from "node:assert/strict";
import test from "node:test";
import type { PersonId, SessionId } from "@earendil-works/pi-roam/v1";
import { stamp } from "../origin-web.ts";
import { Player } from "../player.ts";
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
test("one local action cannot search, edit, start a fresh queue or act for another person", () => {
	const { player, out, cue } = setup();
	assert.equal(cue(), undefined);
	player.queue.cue(0);
	assert.equal(cue(), undefined);
	player.play();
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
