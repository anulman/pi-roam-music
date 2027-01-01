import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import {
	createHost,
	defineFacet,
	BACKGROUND_CONTEXT,
} from "@earendil-works/pi-roam/v1";
import { registerRoutes } from "../../audio/routes.ts";
import * as policy from "../../audio/distribution.ts";
import { output, provider, clientKey } from "../../music/output-pins.ts";
import {
	AudioClients,
	Inbox,
	NpmInbox,
	serveInbox,
} from "../../music/output-registry.ts";
import {
	Output,
	registerOutput,
	resolveOutput,
} from "../../voice/voice/output-facet.ts";
import { outputRevision } from "../../voice/voice/output-source.ts";
import { roomEpoch } from "../../voice/room-lease.ts";
import { execFileSync } from "node:child_process";

const head = (path) =>
	execFileSync("git", ["-C", path, "rev-parse", "HEAD"], {
		encoding: "utf8",
	}).trim();
const key = clientKey();
const git = (pin) => ({ kind: "git", ...pin });
const npm = (id, name, version) => ({
	kind: "npm",
	id,
	name: `pi-roam-${name}`,
	version,
});
const music = git({
	id: policy.gitMusic,
	url: "https://github.com/anulman/pi-roam-music",
	commit: head("music"),
});
const audio = git(output);
const voice = git(provider);
const marker = (commit) => Object.freeze({ audio: commit, npmAudio: "0.10" });

test("actual pins identify current inputs and only complete generations work", () => {
	assert.equal(head("voice"), provider.commit);
	assert.equal(head("audio"), outputRevision);
	assert.equal(outputRevision, output.commit);
	assert.equal(key.recovery.audio, output.commit);
	assert.equal(key.recovery.provider, provider);
	const generations = [key, key.current, key.recovery];
	for (const generation of generations) {
		const engine = generation.audio;
		for (const { provider: speaker } of generations) {
			const pair = [{ ...audio, commit: engine }, git(speaker), music];
			const ok = policy.compatible(
				pair,
				voice.id,
				music.id,
				marker(engine),
				key,
			);
			assert.equal(ok, speaker === generation.provider);
		}
	}
});

test("ownership, permission loss and reconnect rotate room identity", () => {
	const next = roomEpoch();
	const first = { agentThing: "one", ticks: ["send"] };
	const id = next("route", first);
	assert.ok(id);
	assert.equal(next("route", first), id);
	assert.equal(next("route", { ...first, ticks: [] }), "");
	const second = next("route", first);
	assert.ok(second && second !== id);
	assert.notEqual(next("route", { ...first, agentThing: "two" }), second);
	assert.equal(next("", first), "");
});

for (const engine of [
	audio,
	npm(policy.npmAudio, "audio", "0.10.1"),
	npm(policy.npmAudio, "audio", "0.10.4"),
]) {
	for (const client of [
		music,
		npm(policy.npmMusic, "music", "0.18.1"),
		npm(policy.npmMusic, "music", "0.18.9"),
	]) {
		test(`admission ${engine.version ?? "git"} / ${client.version ?? "git"}`, () => {
			const accepts = (a, v, m) =>
				policy.compatible(
					[a, v, m],
					voice.id,
					client.id,
					marker(output.commit),
					key,
				);
			assert.ok(accepts(engine, voice, client));
			assert.ok(policy.standalone([engine, client], client.id, key));
			assert.ok(!accepts(engine, { ...voice, commit: "0".repeat(40) }, client));
			assert.ok(!accepts(engine, { ...voice, url: audio.url }, client));
			if (engine.version)
				assert.ok(!accepts({ ...engine, version: "0.11.0" }, voice, client));
			if (client.version)
				assert.ok(!accepts(engine, voice, { ...client, version: "0.18.2-rc" }));
		});
	}
}

for (const engine of [audio.id, policy.npmAudio]) {
	for (const [client, inbox] of [
		[music.id, Inbox],
		[policy.npmMusic, NpmInbox],
	]) {
		test(`Chord routes ${engine} to ${client} and retires active drivers`, async (t) => {
			globalThis.window = new EventTarget();
			globalThis.document = Object.assign(new EventTarget(), {
				visibilityState: "visible",
			});
			const complaints = [];
			const host = createHost({
				onError: (error) => complaints.push(error),
				readyTimeout: 10000,
			});
			t.after(() => host.close(BACKGROUND_CONTEXT));
			let routes, resolve;
			const facets = new Map([
				[
					engine,
					(h) => {
						routes = registerRoutes(h);
					},
				],
				[voice.id, registerOutput],
				[
					client,
					(h, self) => {
						resolve = serveInbox(h);
						self.contribute(AudioClients, key);
					},
				],
			]);
			const entries = Array.from(facets, ([name, init]) => ({
				name,
				facet: defineFacet(init),
			}));
			const loaded = await host.load(entries, BACKGROUND_CONTEXT);
			assert.deepEqual(loaded.failed, []);
			await settle();
			routes.select({ provider: voice.id, client, allowed: () => true });
			await settle();
			const outputToken = host.usableRegistry(Output).value;
			const musicToken = host.usableRegistry(inbox).value;
			assert.ok(resolveOutput(outputToken, engine));
			assert.ok(!resolveOutput(outputToken, "other"));
			assert.ok(!resolve(musicToken, "other"));
			const port = resolve(musicToken, engine);
			const { signal } = new AbortController();
			assert.ok(!port.driver({ ...key }, signal));
			const connection = port.driver(key, signal);
			assert.equal(connection.signal.aborted, false);
			routes.select(undefined);
			await settle();
			assert.equal(connection.signal.aborted, true);
			assert.ok(!port.driver(key, signal));
			assert.ok(!resolveOutput(outputToken, engine));
			assert.deepEqual(complaints, []);
		});
	}
}
