import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as tick } from "node:timers/promises";
import { registerHooks } from "node:module";
// Prepare a top-level inline player before the test fixture starts speech.
const fixture = new URL(
	"../../audio/test/interruption-fixture.mjs",
	import.meta.url,
);
const hooks = registerHooks({
	load(url, context, next) {
		const result = next(url, context);
		if (url !== fixture.href) return result;
		const original = result.source.toString();
		const source = original
			.replace("startMuted = true)", "startMuted = true, initialize)")
			.replace(
				"const system = voiceSystem",
				"initialize(f); const system = voiceSystem",
			)
			.replace('f.visibility("hidden");', "");
		return { ...result, source };
	},
});
const { muted } = await import(fixture);
hooks.deregister();
import { Playlist } from "../../audio/mse.ts";
import { Player } from "../../music/player.ts";

async function setup(t, headset) {
	const tracks = ["First", "Second"].map((title) => ({
		title,
		type: "flac",
		id: crypto.randomUUID(),
		file: { size: 8192, read: async (_, n) => new Uint8Array(n) },
	}));
	const p = new Player();
	const f = await muted("voice", headset, true, (f) => {
		const view = f.el.ownerDocument.defaultView;
		Object.assign(window, {
			navigator,
			top: window,
			MediaMetadata: view.MediaMetadata,
		});
		f.el.ownerDocument.defaultView = window;
		f.frame.queue = new Playlist();
		f.frame.queue.inline = true;
		const open = f.frame.open;
		f.frame.open = (...args) => {
			f.frame.lastOffset = args[5];
			return open(...args);
		};
		f.frame.supports = () => true;
		p.connect("test", { name: "Memory", ranges: true, tracks }, p.generation);
		p.bindPort("test", () => f.client);
		p.confirmAccess(p.epoch(), {});
	});
	t.after(f.close);
	navigator.userActivation.isActive = false;
	const cmd = (cmd, params = {}) => p.control({ cmd, ...params }, true);
	assert.ok(cmd("play", { query: "First" }).accepted);
	await tick(20);
	f.el.dispatchEvent(new Event("loadedmetadata"));
	f.seek(17);
	assert.equal(p.phase, "playing");
	assert.equal(p.position, 17);
	return { f, p, cmd, tracks };
}

function staysMuted(f) {
	f.stale({});
	assert.ok(f.duplex.muted);
	assert.ok(!f.duplex.inputRequested);
	assert.ok(!f.events.includes("input"));
	assert.equal(f.events.filter((e) => e === "capture").length, 1);
}

for (const headset of [false, true]) {
	for (const hidden of ["hidden", "unknown"]) {
		for (const before of [false, true]) {
			for (const via of ["button", "system", "talk", "native"]) {
				test(`preserve position ${via} ${hidden} before=${before} headset=${headset}`, async (t) => {
					const { f, p, cmd } = await setup(t, headset);
					if (!before) f.visibility(hidden);
					switch (via) {
						case "button":
							p.pause();
							break;
						case "talk":
							cmd("talk");
							break;
						case "system":
							f.action("pause");
							break;
						case "native":
							f.el.pause();
							f.paused();
							break;
					}
					if (before) f.visibility(hidden);
					await tick(35);
					assert.equal(p.phase, via === "talk" ? "talking" : "paused");
					assert.ok(f.el.loop && !f.el.paused);
					f.seek(2);
					assert.equal(p.position, 17);
					staysMuted(f);
					assert.ok(cmd("resume").accepted);
					await tick(35);
					assert.equal(p.phase, "playing");
					assert.equal(p.track.title, "First");
					assert.equal(f.frame.lastOffset, 17);
					staysMuted(f);
				});
			}
		}
	}
	for (const action of [
		"skip",
		"ended",
		"clear",
		"revoke",
		"stop",
		"replace",
	]) {
		test(`hidden handback ${action} headset=${headset}`, async (t) => {
			const { f, p, cmd, tracks } = await setup(t, headset);
			f.visibility("hidden");
			const revision = p.queue.revision;
			cmd("append", { ids: [tracks[1].id] });
			await tick(15);
			assert.equal(cmd("start", { revision, position: 1 }).error, "stale");
			switch (action) {
				case "skip": {
					const cue = p.localCue("test", "chat");
					assert.ok(!p.localAction("test", "chat", cue, "next", false));
					assert.ok(p.localAction("test", "chat", cue, "next", true));
					break;
				}
				case "ended":
					f.el.ended = true;
					f.el.paused = true;
					f.el.dispatchEvent(new Event("ended"));
					break;
				case "clear":
					cmd("clear", { revision: p.queue.revision });
					break;
				case "revoke":
					p.revokeAccess();
					break;
				case "stop":
					f.action("stop");
					break;
				case "replace":
					assert.ok(cmd("play", { query: "Second" }).accepted);
					break;
			}
			await tick(35);
			if (["skip", "ended", "replace"].includes(action)) {
				assert.equal(p.phase, "playing");
				assert.equal(p.track.title, "Second");
			} else {
				assert.notEqual(p.phase, "playing");
				assert.ok(f.el.loop && !f.el.paused);
				f.visibility("visible");
				await tick(35);
				assert.ok(!f.el.loop || f.el.paused);
			}
			staysMuted(f);
		});
	}
}

for (const headset of [true, false]) {
	for (const cause of [
		"stop",
		"grant",
		"room",
		"pagehide",
		"interruption",
		"native",
	]) {
		test(`parked selection stays silent on ${cause}, headset=${headset}`, async (t) => {
			const { p, f } = await setup(t, headset);
			f.visibility("hidden");
			p.pause();
			await tick(35);
			assert.ok(f.el.loop && !f.el.paused);
			const plays = f.log.filter((x) => x === "play").length;
			switch (cause) {
				case "stop":
					f.voice.abort();
					break;
				case "grant":
					f.grant.abort();
					break;
				case "room":
					f.duplex.dispatch({ type: "disconnect", forbidden: true });
					break;
				case "pagehide":
					window.dispatchEvent(new Event("pagehide"));
					break;
				case "interruption":
					f.interrupt();
					break;
				case "native":
					f.el.pause();
					f.paused();
					break;
			}
			await tick(35);
			assert.ok(!f.el.loop || f.el.paused);
			if (cause === "interruption") f.release();
			await tick(35);
			assert.equal(f.log.filter((x) => x === "play").length, plays);
			assert.ok(!f.events.includes("input"));
		});
	}
}
