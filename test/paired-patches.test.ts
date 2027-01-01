import assert from "node:assert/strict";
import test from "node:test";
import type { SourcesListing } from "@earendil-works/pi-roam/v1/server";
import { approvedAudio } from "../audio-source.ts";
import { clientKey, output, provider } from "../output-pins.ts";

test("all reviewed Git revisions need a unique current immutable Audio source", () => {
	const key = clientKey();
	assert.equal(key.audio, "deca06d73c538bb9718dcd39d530d0f59107c11f");
	assert.equal(key.provider.commit, "33ab9faf376a7246dff14fba5a1ce401edb202f8");
	assert.equal(key.current.audio, "f4e9bac7f928b3923b041078f13ee6dd0be7b796");
	assert.equal(key.current.provider.commit, "49a0a6ed735b0d79e64af597ae4ad8af9ded7e51");
	assert.equal(key.recovery.audio, output.commit);
	assert.equal(key.recovery.provider, provider);
	for (const pair of [key, key.current, key.recovery]) {
		assert.ok(Object.isFrozen(pair) && Object.isFrozen(pair.provider));
		const running = { kind: "git", url: output.url, ref: { kind: "commit" }, commit: pair.audio };
		const row = {
			admitted: true,
			repository: output.id,
			source: `git:${output.url.slice(8)}`,
			shadows: [],
			case: "current",
			state: { kind: "ready" },
			pending: null,
			wanted: null,
			pinned: true,
			running,
		};
		const allowed = (...sources: unknown[]) =>
			approvedAudio({ kind: "ready", sources, updateChecks: null } as SourcesListing);
		assert(allowed(row));
		assert(!allowed(row, row));
		for (const change of [
			{ pinned: false },
			{ pending: {} },
			{ wanted: running },
			{ shadows: ["stale"] },
			{ running: { ...running, commit: "0".repeat(40) } },
			{ running: { ...running, ref: { kind: "tag" } } },
			{ running: { ...running, url: `${output.url}-other` } },
		])
			assert(!allowed({ ...row, ...change }));
	}
});
