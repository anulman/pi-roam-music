import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdirSync } from "node:fs";
import pins from "./matched.json" with { type: "json" };

const roles = ["audio", "devices", "music", "voice"];
assert.deepEqual(Object.keys(pins).sort(), roles);
for (const role of roles) {
	const commit = pins[role];
	assert.match(commit, /^[0-9a-f]{40}$/);
	mkdirSync(role);
	const git = (...args) => execFileSync("git", args, { cwd: role, encoding: "utf8" }).trim();
	git("init", "-q");
	git("fetch", "-q", "--depth=1", "--no-tags", `https://github.com/anulman/pi-roam-${role}.git`, commit);
	git("checkout", "-q", "--detach", "FETCH_HEAD");
	assert.equal(git("rev-parse", "HEAD"), commit);
	const pkg = JSON.parse(readFileSync(`${role}/package.json`));
	assert.equal(pkg.repository, `github:anulman/pi-roam-${role}`);
	assert.equal(pkg.version, JSON.parse(readFileSync(`${role}/plugin.json`)).version);
	console.log(role, pkg.version, commit);
}

const { output, provider, clientKey } = await import("../music/output-pins.ts");
const { compatible, repository, gitVoice, gitMusic } = await import("../audio/distribution.ts");
assert.equal(output.commit, pins.audio);
assert.equal(provider.commit, pins.voice);
const voice = readFileSync("voice/voice/output-source.ts", "utf8");
assert.equal(voice.match(/^export const outputRevision = "([a-f0-9]{40})";$/m)?.[1], pins.audio);
const sources = Object.entries({ audio: repository, voice: gitVoice, music: gitMusic }).map(([role, id]) => ({
	id, kind: "git", url: `https://github.com/anulman/pi-roam-${role}`, commit: pins[role],
}));
const marker = Object.freeze({ audio: pins.audio, npmAudio: "0.10" });
assert(compatible(sources, gitVoice, gitMusic, marker, clientKey()));
sources[1].commit = clientKey().provider.commit;
assert(!compatible(sources, gitVoice, gitMusic, marker, clientKey()), "rejected mixed Voice and Audio required");
