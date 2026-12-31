import assert from "node:assert/strict";
import test from "node:test";
import { Player } from "../player.ts";
import { bind } from "./fixture.ts";

function setup(t: test.TestContext) {
	Object.defineProperty(globalThis, "document", { value: { visibilityState: "hidden" }, configurable: true });
	t.after(() => Reflect.deleteProperty(globalThis, "document"));
	const player = new Player();
	const driver = bind(player);
	const tracks = ["Alpha", "Beta", "Gamma"].map((title) => ({
		id: title,
		title,
		type: "flac",
		file: { size: 8192, read: async (_: number, n: number) => new Uint8Array(n) },
	}));
	player.connect("owner", { name: "Private", ranges: true, tracks }, 0);
	const named = () => player.control({ cmd: "play", query: "Alpha" }, true);
	assert.deepEqual(named(), { accepted: true });
	const revision = player.queue.revision;
	const edit = { cmd: "replace" as const, revision, ids: ["Gamma", "Beta"] };
	const album = () => player.control(edit, true, true);
	const dispatch = driver.dispatch.bind(driver);
	driver.dispatch = (command) => {
		if (command.type !== "switch") return dispatch(command);
		driver.commands.push(command);
		if (command.from !== driver.items?.current.id) return false;
		driver.items = command.selection;
		driver.report("playing");
		return true;
	};
	driver.state.prepared = true;
	driver.commands.length = 0;
	return { player, driver, named, edit, album };
}

test("a single explicit hidden replacement changes occurrences and keeps album order", (t) => {
	const { player, driver, album, named } = setup(t);
	const prior = driver.items?.current;
	assert(!("error" in album()));
	assert.deepEqual(
		driver.commands.map((c) => c.type),
		["switch"],
	);
	assert.equal(prior?.available?.(), false);
	assert.equal(player.track?.title, "Gamma");
	assert.equal(driver.items?.next?.title, "Beta");
	assert.equal(player.queue.current, 0);
	assert.deepEqual(album(), { error: "stale" });
	assert.deepEqual(named(), { accepted: true });
	const first = driver.items?.current;
	assert.deepEqual(named(), { accepted: true });
	assert.notEqual(driver.items?.current.id, first?.id);
	assert.deepEqual(
		driver.commands.map((c) => c.type),
		["switch", "switch", "switch"],
	);
	player.revokeAccess();
	assert.equal(driver.snapshot().phase, "idle");
});

test("a denied switch never falls back to destructive replace or ordinary play", (t) => {
	const { player, driver, album, edit } = setup(t);
	const prior = driver.items;
	assert("error" in player.control(edit, false, true));
	assert("error" in player.control({ cmd: "play", query: "Gamma" }, false));
	assert("error" in player.control({ ...edit, ids: ["missing"] }, true, true));
	assert.equal(driver.commands.length, 0);
	driver.dispatch = (c) => {
		driver.commands.push(c);
		return false;
	};
	assert.deepEqual(album(), { error: "unavailable" });
	assert.deepEqual(
		driver.commands.map((c) => c.type),
		["switch"],
	);
	assert.equal(driver.items, prior);
	assert.equal(prior?.current.available?.(), true);
	assert.equal(player.phase, "playing");
	assert.equal(player.queue.revision, edit.revision);
});

test("paused output is not a live switch; ordinary replacement stops without playing", (t) => {
	const { player, driver, named } = setup(t);
	player.pause();
	player.pause();
	assert.deepEqual(named(), { error: "unavailable" });
	assert(!("error" in player.control({ cmd: "replace", ids: ["Gamma"] })));
	assert.deepEqual(
		driver.commands.map((c) => c.type),
		["pause", "pause", "stop"],
	);
	assert.equal(player.queue.current, -1);
	assert.equal(player.phase, "idle");
});
