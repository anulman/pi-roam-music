import assert from "node:assert/strict";
import test from "node:test";
import { Player } from "../player.ts";
import { Output } from "./fixture.ts";

for (const gate of ["agent", "library", "changed", "expired", "revoke", "pause", "stale", "unbound"])
	test(`playback after a gap: ${gate}`, () => {
		const p = new Player(),
			scope = {};
		let resumed = 0;
		const out = Object.assign(new Output(), {
			continueAfterGap(id: string) {
				assert.equal(out.items?.current.id, id);
				assert(p.available);
				resumed++;
				out.state.reason = undefined;
				out.report("playing");
			},
		});
		const end = p.bindPort("owner", () => out);
		p.connect(
			"owner",
			{ name: "demo", remembered: true, tracks: [{ title: "a", id: "a", load: async () => new Blob(["a"]) }] },
			0,
		);
		p.guard("g");
		p.confirmAccess(0, scope);
		p.execute({ cmd: "replace", ids: ["a", "a"] });
		assert(p.select(1, true));
		out.state.reason = "network";
		out.report("playing", 36);
		p.transport(false);
		assert.equal(p.queueState().phase, "buffering");
		assert.equal(p.loading, "Buffering…");
		assert.equal(p.seekToken > 0, true);
		const old = p.epoch() - 1;
		p.checked(old, true);
		p.confirmAccess(old, scope);
		p.transport(true);
		assert.equal(resumed, 0);
		if (gate === "unbound") end?.();
		if (gate === "pause") {
			out.state.reason = undefined;
			p.pause();
		}
		if (gate === "revoke") p.revokeAccess();
		if (gate === "library") p.confirmAccess(p.epoch(), scope);
		assert.equal(resumed, 0);
		p.checked(p.epoch(), gate !== "expired");
		if (gate !== "library") assert.equal(resumed, 0);
		if (gate !== "stale") p.confirmAccess(p.epoch(), gate === "changed" ? {} : scope);
		assert.equal(resumed, Number(gate === "library" || gate === "agent"));
		assert.equal(out.commands.filter((x) => x.type === "play").length, 1);
		assert.equal(p.queue.current, 1);
		if (gate !== "stale") assert.notEqual(p.queueState().phase, "buffering");
		p.disconnect();
	});
