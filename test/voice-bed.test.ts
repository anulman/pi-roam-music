import assert from "node:assert/strict";
import test from "node:test";
import { Player } from "../player.ts";
import { bind } from "./fixture.ts";

test("without a library, Voice is prepared without granting Music a shared output", () => {
	const player = new Player();
	const output = bind(player);
	const assertLast = (solo: boolean, shared: boolean) => {
		const last = output.commands.at(-1);
		assert(last?.type === "configure");
		assert.equal(!!last.idleVoice, solo);
		assert.equal(last.shared, shared);
	};
	assertLast(true, false);
	player.beginRestore("owner", new AbortController().signal);
	assertLast(false, true);
	player.cancelRestore();
	assertLast(true, false);
	player.beginRestore("other", new AbortController().signal);
	assertLast(false, false);
	player.disconnect();
	assertLast(true, false);
	assert.equal(output.items, undefined);
});
