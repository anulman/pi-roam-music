import { test } from "node:test";
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { testServer, owner } from "@earendil-works/pi-roam/v1/testing";
import { ControlPlugins } from "@earendil-works/pi-roam/v1/control";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { AudioSource } from "../../music/output-registry.ts";
import { Route } from "../../music/commands/session-output.ts";
import { approvedAudio } from "../../music/audio-source.ts";
import { approvedOutput } from "../../voice/output-source.ts";
import { deployment } from "../../voice/room-lease.ts";
import { registry } from "./registry.mjs";
import { recorder } from "./recorder.mjs";

async function value(read) {
	const watch = await read({ advance() {}, end() {} }, context);
	try {
		return watch.value;
	} finally {
		watch.detach();
	}
}

test("plugin manager: mixed channels, recorder, update and removal", async (t) => {
	const { git, npm, bump } = await registry(t);
	const server = await testServer({}, context);
	try {
		const user = await owner(server, context);
		const admin = await server.client(user, context);
		const api = (method, params) =>
			admin.root(async (c) => {
				const control = await c.get(ControlPlugins, {});
				return control[method](params, c);
			}, context);
		const { plugins } = (await server.host.registry(ServerRuntime, context))
			.value;
		const source = {};
		async function add(role, channel) {
			console.log("testing", channel[role]);
			const lookup = await api("lookUp", { source: channel[role] });
			assert.equal(lookup.kind, "ready", lookup.why);
			const result = await api("install", {
				ticket: lookup.ticket,
				turnOn: lookup.offered,
			});
			assert.equal(result.kind, "installed", result.why);
			assert.equal(result.rollout.kind, "applied");
			for (const step of result.rollout.record.steps)
				for (const host of step.hosts) assert.deepEqual(host.failed, []);
			source[role] = result.source;
		}
		async function remove(role) {
			const result = await api("removeSource", { source: source[role] });
			assert.equal(result.kind, "changed");
			assert.equal(result.rollout.kind, "applied");
			delete source[role];
		}
		async function verify() {
			const listing = await value(plugins.sources.listed);
			assert.ok(approvedAudio(listing));
			assert.ok(approvedOutput(listing));
			if (source.voice) {
				const switches = await value(plugins.projection);
				const owed = await value(plugins.owed);
				assert.ok(deployment(listing, switches, owed));
				const conflicting = {
					...listing,
					sources: [...listing.sources, ...listing.sources],
				};
				assert.ok(!deployment(conflicting, switches, owed));
				assert.ok(!approvedOutput(conflicting));
			}
			const active = await server.host.root(
				async (c) => (await c.get(Route, {})).active.value,
				context,
			);
			const guard = await admin.root(
				async (c) => (await c.get(AudioSource, {})).guard.value,
				context,
			);
			assert.ok(active && guard);
			return { active, guard };
		}
		await add("devices", npm);
		for (const engine of [git, npm]) {
			await add("audio", engine);
			if (engine === npm) {
				await add("music", npm);
				await verify();
				await remove("music");
			}
			await add("voice", git);
			for (const client of [git, npm]) {
				await add("music", client);
				await verify();
				if (engine === npm && client === npm) {
					for (const role of ["audio", "music", "devices"]) {
						const previous = await verify();
						const version = bump(role);
						const checks = await api("checkUpdates", {});
						assert.equal(
							checks.find((row) => row.source === source[role]).update.result.to
								.version,
							version,
						);
						assert.deepEqual(await verify(), previous);
						const change = await api("update", { source: source[role] });
						assert.equal(change.sources[0].outcome.kind, "updated");
						assert.equal(change.rollout.kind, "applied");
						const current = await verify();
						if (role !== "devices") {
							assert.notEqual(current.active, previous.active);
							assert.notEqual(current.guard, previous.guard);
							const stale = await admin.root(
								async (c) =>
									(await c.get(AudioSource, {})).verify(
										{ guard: previous.guard },
										c,
									),
								context,
							);
							assert.equal(stale, false);
						}
					}
				}
				await remove("music");
			}
			if (engine === git) await recorder(server, user);
			await remove("voice");
			await remove("audio");
		}
		await remove("devices");
		const problems = server.errors.filter(
			(e) =>
				!(
					e.kind === "host" &&
					e.error.kind === "registry_undeclared" &&
					e.error.registry === "anulman.debug.catalog"
				),
		);
		assert.deepEqual(
			problems.map((e) => e.error.kind),
			[],
		);
	} finally {
		await server.close(context);
	}
});
