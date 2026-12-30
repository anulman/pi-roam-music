import assert from "node:assert/strict";
import test from "node:test";
import { Player } from "../player.ts";
import { bind } from "./fixture.ts";

test("without a library, Voice opt-in never grants Music a shared output", () => {
	const player = new Player();
	const output = bind(player);
	const assertLast = (solo: boolean, shared: boolean) => {
		const last = output.commands.at(-1);
		assert(last?.type === "configure");
		assert.equal(!!last.idleVoice, solo);
		assert.equal(last.shared, shared);
	};
	assertLast(false, false);
	player.configureShared("owner", true);
	assertLast(true, false);
	player.configureShared("owner", false);
	assertLast(false, false);
	player.beginRestore("owner", new AbortController().signal);
	player.configureShared("owner", true);
	assertLast(false, true);
	player.disconnect();
});
