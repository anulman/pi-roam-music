import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { Player } from "../../player.ts";
import { identify } from "../../queue-memory.ts";
import { fixture } from "../flac-fixture.ts";

const saved = host({
	open() {
		const p = new Player(),
			page = { visibilityState: "visible" },
			restore = new AbortController(),
			bytes = fixture(16),
			pull = Promise.withResolvers();
		globalThis.document = page;
		const s = {
			p,
			page,
			pull,
			epoch: 0,
			requests: 0,
			reads: 0,
			starts: 0,
			bad: false,
			mode: "ready",
			available: false,
			deny: false,
		};
		const tracks = ["A", "B"].map((id) => {
			const track = {
				id,
				title: id,
				load() {
					s.bad = true;
					throw Error("whole");
				},
				flac: {
					size: 37774250,
					async read(at, n) {
						s.reads++;
						s.bad ||= id !== "B" || at !== 0 || n !== 262144;
						await pull.promise;
						const data = new Uint8Array(n);
						data.set(bytes);
						return data;
					},
				},
			};
			identify(track, id);
			return track;
		});
		p.beginRestore("u", restore.signal);
		p.configureShared("u", true);
		assert(!!p.receiver.prepare(), "prepare-before-restore");
		let request: AbortSignal | undefined;
		const grant = new AbortController(),
			token = { signal: grant.signal, finish: () => false };
		p.receiver.ready({
			sampleRate: 48000,
			get available() {
				return page.visibilityState === "visible";
			},
			get epoch() {
				return s.epoch;
			},
			revoke() {},
			requestStart(signal) {
				s.requests++;
				request = signal;
				if (!s.deny) return token;
			},
			async stream(source, signal, proof, at) {
				s.bad ||= signal !== request || proof !== token || at !== 17;
				return {
					duration: source.frames / source.sampleRate,
					position: () => at,
					pause() {},
					dispose() {},
					quiet() {},
					play(offset, _end, _interrupt, _hold, key) {
						s.starts++;
						s.bad ||= key !== token || signal.aborted || offset !== 17;
						return true;
					},
				};
			},
		});
		p.connect(
			"u",
			{ name: "demo", tracks, remembered: true },
			0,
			{ initial: { items: ["A", "B", "A"], cue: 1, seconds: 17 }, write: async () => true },
			restore.signal,
		);
		page.visibilityState = "hidden";
		s.epoch++;
		assert(p.position === 17 && p.queue.current === 1 && p.phase === "paused" && !s.requests, "restore-only");
		return s;
	},
	async act(s, c) {
		const { p, page } = s;
		if (c === "range") {
			s.pull.resolve();
			s.available = true;
		}
		if (c === "cycle") {
			page.visibilityState = "visible";
			p.lifecycle();
			page.visibilityState = "hidden";
			s.epoch++;
			p.lifecycle();
			if (s.mode === "loading" || s.mode === "denied") s.mode = "blocked";
		}
		if (c === "pause" || c === "off" || (c === "revoke" && s.mode === "loading")) {
			if (c === "off") p.configureShared("u", false);
			else if (c === "pause") p.pause();
			else p.revokeAccess();
			if (s.mode === "playing") s.mode = "stopped";
			else if (s.mode !== "stopped") s.mode = "blocked";
		}
		if ((c === "play" || c === "resume" || c === "deny") && s.mode !== "stopped" && s.mode !== "denied") {
			s.deny = c === "deny";
			p.control({ cmd: s.deny ? "resume" : c });
			if (s.mode === "ready") {
				assert(s.requests === 1, "one-fresh-admission");
				s.mode = s.deny ? "denied" : "loading";
			}
		}
		for (let i = 0; i < 96; i++) await Promise.resolve();
		if (s.available && s.mode === "loading") s.mode = "playing";
		assert(s.starts === Number(s.mode === "playing" || s.mode === "stopped"), "only-live-start");
		assert(!s.bad && s.reads <= 1 && s.requests <= 1, "scoped-bounded-read");
		assert(p.queue.current === 1, "same-occurrence");
	},
	observe: (s) => s.starts,
	close(s) {
		s.p.disconnect();
		Reflect.deleteProperty(globalThis, "document");
	},
});
export default test({
	id: "resume",
	hosts: { saved },
	maxSteps: 12,
	choices: () => ["resume", "play", "cycle", "deny", "range", "pause", "revoke", "off"].map((c) => choice(c)),
	act(w, c) {
		w.hosts.saved.send(c);
	},
});
