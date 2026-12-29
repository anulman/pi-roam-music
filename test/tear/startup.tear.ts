import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { NativeFrame } from "../../native-frame.ts";
import { Player } from "../../player.ts";

const client = host({
	open() {
		const page = { visibilityState: "visible" },
			player = new Player(),
			primer = Promise.withResolvers(),
			startup = Promise.withResolvers(),
			route = new AbortController();
		const s = {
			page,
			player,
			startup,
			primer,
			route,
			tries: 0,
			plays: 0,
			allowed: true,
			expected: 0,
			clock: 0,
			started: undefined,
			queue: new Map(),
			ready: false,
			running: false,
			epoch: 2,
			clear: false,
		};
		const element = {
			ownerDocument: { defaultView: { navigator: {} } },
			paused: true,
			muted: false,
			networkState: 3,
			readyState: 0,
			play() {
				s.plays++;
				this.paused = false;
				return primer.promise;
			},
			pause() {
				this.paused = true;
			},
			removeAttribute() {},
			load() {
				s.started = s.clock;
				this.networkState = s.clear ? 0 : 3;
			},
			addEventListener() {},
		};
		const output = {
			startupEpoch: startup.promise,
			get available() {
				return s.running && page.visibilityState === "visible";
			},
			get epoch() {
				return s.running ? s.epoch : -1;
			},
			native(a) {
				s.tries++;
				assert(
					a === element && a.paused && a.networkState === 0 && this.available && s.allowed,
					"only-ready-child",
				);
				return { signal: route.signal, dispose: () => route.abort(), gain: () => true };
			},
			revoke() {
				route.abort();
			},
		};
		const original = { setTimeout, clearTimeout, create: NativeFrame.create, performance: globalThis.performance };
		Object.defineProperty(globalThis, "performance", { configurable: true, value: { now: () => s.clock } });
		globalThis.document = page;
		NativeFrame.create = () => ({ createAudio: () => element, dispose() {} });
		globalThis.setTimeout = (fn, ms) => {
			s.queue.set(fn, s.clock + ms);
			return fn;
		};
		globalThis.clearTimeout = (id) => s.queue.delete(id);
		player.connect("u", { name: "library", tracks: [{ id: "a", title: "A" }] }, 0);
		player.configureShared("u", true);
		assert(!!player.receiver.prepare(), "prepared");
		player.receiver.gesture();
		player.receiver.ready(output);
		return { s, original, element, output };
	},
	async act({ s, element, output }, cmd) {
		if (cmd === "prime" && !s.ready) {
			s.ready = true;
			s.primer.resolve();
			for (let i = 0; i < 4; i++) await Promise.resolve();
		}
		if (cmd === "empty") {
			s.clear = true;
			element.networkState = 0;
		}
		if (cmd === "reloss" && s.running) {
			s.allowed = false;
			s.epoch++;
			if (s.tries) s.route.abort();
		}
		if (cmd === "run" || cmd === "fast") {
			s.running = true;
			s.startup.resolve(s.epoch);
			if (cmd === "fast") {
				s.allowed = false;
				s.epoch++;
				if (s.tries) s.route.abort();
			}
			await Promise.resolve();
		}
		if (cmd === "hide") {
			s.allowed = false;
			s.page.visibilityState = "hidden";
			s.player.lifecycle();
		}
		if (cmd === "show") {
			s.page.visibilityState = "visible";
			s.player.lifecycle();
		}
		if (cmd === "off") {
			s.allowed = false;
			s.player.configureShared("u", false);
		}
		if (cmd === "closed") {
			s.allowed = false;
			s.player.receiver.closed(output);
		}
		if (cmd === "loss" && s.tries) s.route.abort();
		s.clock += cmd === "expire" ? 2000 : 20;
		if (s.clock >= (s.started ?? 0) + 1500) s.allowed = false;
		if (s.allowed && s.ready && s.clear && s.running) s.expected = 1;
		for (const [fn, when] of [...s.queue])
			if (s.clock >= when) {
				s.queue.delete(fn);
				fn();
			}
		assert(s.tries === s.expected, "visible-readiness");
		assert(s.plays === 1, "never-replay-primer");
	},
	observe: ({ s }) => s.tries,
	close({ s, original }) {
		s.player.disconnect();
		NativeFrame.create = original.create;
		globalThis.setTimeout = original.setTimeout;
		globalThis.clearTimeout = original.clearTimeout;
		Object.defineProperty(globalThis, "performance", { configurable: true, value: original.performance });
		Reflect.deleteProperty(globalThis, "document");
	},
});
export default test({
	id: "startup",
	hosts: { client },
	maxSteps: 12,
	choices: () =>
		[
			"prime",
			"run",
			"empty",
			"prime",
			"run",
			"empty",
			"hide",
			"show",
			"off",
			"closed",
			"fast",
			"reloss",
			"loss",
			"expire",
		].map((x) => choice(x)),
	act(w, c) {
		w.hosts.client.send(c);
	},
});
