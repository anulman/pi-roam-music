import assert from "node:assert/strict";
import test from "node:test";
import { Player } from "../player.ts";
import { bind } from "./fixture.ts";

test("overlap and short gaps hold one reduction request, never playback; gain reflects the actual target", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const p = new Player();
	const output = bind(p);
	p.connect("owner", { name: "fixture", tracks: [{ title: "One", id: "one", load: async () => new Blob(["a"]) }] }, 0);
	const voice = (userSpeaking = false, agentSpeaking = false) => p.speech.activity({ userSpeaking, agentSpeaking });
	voice();
	p.playOnly(p.library!.tracks[0]);
	output.commands = [];
	voice(true);
	assert.equal(p.playbackGain, undefined);
	output.state.gain = 0.2;
	voice(true, true);
	voice(false, true);
	assert.equal(p.playbackGain, 0.2);
	voice();
	t.mock.timers.tick(349);
	assert.ok(p.speech.quiet);
	voice(true);
	t.mock.timers.tick(350);
	assert.ok(p.speech.quiet);
	voice();
	t.mock.timers.tick(350);
	assert.equal(p.speech.quiet, false);
	voice(true);
	p.speech.activity(undefined);
	assert.equal(p.speech.quiet, false);
	p.speech.activity(undefined);
	assert.ok(output.commands.every((c) => c.type === "configure"));
	p.pause(true);
	voice(true);
	voice();
	assert.equal(p.phase, "talking");
	assert.equal(p.playbackGain, undefined);
	p.disconnect();
});

test("reconnecting mid-speech ducks the matching library only", () => {
	const p = new Player();
	const output = bind(p);
	p.speech.activity({ userSpeaking: false, agentSpeaking: true });
	for (const person of ["owner", "other", "owner"]) {
		p.connect(
			person,
			{ name: "fixture", tracks: [{ title: "One", id: "one", load: async () => new Blob() }] },
			p.generation,
		);
		const policy = output.commands.at(-1);
		assert.ok(policy?.type === "configure");
		assert.equal(policy.duck, person === "owner");
		assert.equal(policy.quiet, person === "owner");
		p.disconnect();
	}
	assert.equal(output.items, undefined);
});
