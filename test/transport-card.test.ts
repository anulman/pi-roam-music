import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { visibleTap } from "../commands/tap.ts";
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
	assert(player.localAction("owner", session, cue()!, "next"));
	assert.equal(player.track?.title, "blue");
	assert(!player.localAction("owner", session, cue()!, "next"));
	assert(player.localAction("owner", session, cue()!, "previous"));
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

for (const outcome of ["approve", "hidden", "hide-return", "pagehide", "reject"])
	test(`pending tap ${outcome} before claim reply`, async () => {
		const { player, cue, out } = setup();
		player.play();
		player.pause();
		const id = cue()!;
		const page = new EventTarget();
		const doc = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
		let settle!: (yes: boolean) => void;
		const grant = new Promise<boolean>((ok) => {
			settle = ok;
		});
		const result = visibleTap(
			page,
			doc,
			() => grant,
			() => (player.localAction("owner", session, id, "resume") ? "accepted" : "refused"),
		);
		if (outcome === "pagehide") page.dispatchEvent(new Event("pagehide"));
		if (outcome === "hidden" || outcome === "hide-return") {
			doc.visibilityState = "hidden";
			doc.dispatchEvent(new Event("visibilitychange"));
			if (outcome === "hide-return") {
				doc.visibilityState = "visible";
				doc.dispatchEvent(new Event("visibilitychange"));
			}
		}
		settle(outcome !== "reject");
		assert.equal(await result, outcome === "approve" ? "accepted" : undefined);
		assert.equal(out.snapshot().phase, outcome === "approve" ? "playing" : "paused");
		assert.equal(getEventListeners(page, "pagehide").length, 0);
		assert.equal(getEventListeners(doc, "visibilitychange").length, 0);
	});

test("a stalled claim clears the pending card and a late approval never plays", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { player, out, cue } = setup();
	player.play();
	player.pause();
	const key = cue()!;
	const page = new EventTarget();
	const doc = Object.assign(new EventTarget(), { visibilityState: "visible" as const });
	let settle!: (yes: boolean) => void;
	const grant = new Promise<boolean>((ok) => {
		settle = ok;
	});
	const pending = visibleTap(
		page,
		doc,
		() => grant,
		() => (player.localAction("owner", session, key, "resume") ? "accepted" : "refused"),
	);
	t.mock.timers.tick(4000);
	assert.equal(await pending, undefined);
	assert.equal(getEventListeners(page, "pagehide").length, 0);
	assert.equal(getEventListeners(doc, "visibilitychange").length, 0);
	settle(true);
	await grant;
	assert.equal(out.snapshot().phase, "paused");
});
