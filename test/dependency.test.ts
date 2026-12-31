import assert from "node:assert/strict";
import test from "node:test";
import { local } from "../local.ts";
import { Player } from "../player.ts";
import { bind } from "./fixture.ts";

test("local files require a live Audio binding for the library owner", async () => {
	const player = new Player();
	const library = local([new File(["first"], "One.wav"), new File(["second"], "Two.wav")]);
	player.connect("owner", library, 0);
	player.execute({ cmd: "replace", ids: library.tracks.map((t) => t.id) });
	const before = player.queueState();
	const unavailable = { error: "unavailable" };
	assert.deepEqual(player.control({ cmd: "play", query: "One" }), unavailable);
	assert.deepEqual(player.execute({ cmd: "start", position: 1, revision: before.revision }), unavailable);
	player.play();
	assert.deepEqual(player.queueState(), before);
	assert.match(player.error, /Pi Roam Audio/);
	const wrong = bind(player, "other");
	assert.equal(player.select(0), false);
	assert.equal(wrong.items, undefined);
	wrong.live.abort();
	const audio = bind(player);
	assert.equal(player.error, "");
	assert.equal(audio.snapshot().phase, "idle");
	player.play();
	const item = audio.items?.current;
	assert.ok(item?.blob);
	assert.equal(await (await item.blob(new AbortController().signal)).text(), "first");
	audio.live.abort();
	assert.equal(item.available?.(), false);
	assert.deepEqual(player.control({ cmd: "resume" }), unavailable);
	const next = bind(player);
	assert.equal(next.snapshot().phase, "idle");
	assert.deepEqual(player.control({ cmd: "resume" }), { accepted: true });
	assert.equal(next.items?.current.title, "One");
});

for (const path of ["query", "start"] as const)
	test(`granted ${path} requests one cold start; editing and stale or ambiguous commands do not`, () => {
		const player = new Player();
		const out = bind(player);
		const tracks = Array.from({ length: 12 }, (_, i) => {
			const title = `Example ${i + 1}`;
			return { id: crypto.randomUUID(), title, filename: `${title}.flac`, load: async () => new Blob() };
		});
		player.connect("owner", { name: "test", tracks }, 0);
		const dispatch = out.dispatch.bind(out);
		out.dispatch = (command) => (command.type !== "play" || !!command.explicitRequest) && dispatch(command);
		if (path === "query") {
			assert.deepEqual(player.control({ cmd: "play", query: "Example" }, true), { error: "ambiguous" });
			assert(!player.track);
			assert.deepEqual(player.control({ cmd: "play", query: tracks[0].filename }, true), { accepted: true });
		} else {
			const ids = tracks.map((t) => t.id);
			const replaced = player.control({ cmd: "replace", ids });
			assert("revision" in replaced);
			assert.equal(replaced.current, -1);
			assert(!out.items);
			const command = { cmd: "start", position: 0, revision: replaced.revision } as const;
			assert.deepEqual(player.control({ ...command, revision: command.revision + 1 }, true), { error: "stale" });
			assert(!player.track);
			assert(!("error" in player.control(command, true)));
			assert.deepEqual(
				player.queue.entries.map((t) => t.id),
				ids,
			);
		}
		assert.equal(player.queue.current, 0);
		assert.equal(player.track, tracks[0]);
		assert.equal(player.phase, "playing");
		assert.equal(out.commands.filter((cmd) => cmd.type === "play").length, 1);
		player.revokeAccess();
		assert.equal(out.state.phase, "idle");
	});

test("a grant can use prepared output but cannot mark its own cold selection", () => {
	const player = new Player();
	const out = bind(player);
	player.connect(
		"owner",
		{ name: "test", tracks: [{ id: crypto.randomUUID(), title: "Example", load: async () => new Blob() }] },
		0,
	);
	assert.deepEqual(player.control({ cmd: "play", query: "Example" }), { accepted: true });
	const inspect = player.control({ cmd: "inspect" });
	assert("revision" in inspect);
	assert(!("error" in player.control({ cmd: "start", position: 0, revision: inspect.revision })));
	assert.deepEqual(
		out.commands.filter((cmd) => cmd.type === "play").map((cmd) => cmd.explicitRequest),
		[undefined, undefined],
	);
});
