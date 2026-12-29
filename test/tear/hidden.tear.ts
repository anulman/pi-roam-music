import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { Player } from "../../player.ts";

const player = host({
	open() {
		const p = new Player();
		const page = { visibilityState: "visible" };
		globalThis.document = page;
		const bytes = new Uint8Array(44);
		bytes.set([102, 76, 97, 67, 128, 0, 0, 34]);
		bytes.set([11, 184, 0, 0, 0, 0, 187, 128], 18);
		const load = Promise.withResolvers();
		const decoded = Promise.withResolvers();
		const grant = new AbortController();
		const token = { signal: grant.signal, finish: () => false };
		const s = {
			p,
			page,
			bytes,
			load,
			decoded,
			grant,
			starts: 0,
			requests: 0,
			expected: 0,
			revoked: false,
			loaded: false,
			ready: false,
			bad: false,
			epoch: 1,
		};
		globalThis.Audio = class {
			paused = true;
			pause() {}
			load() {}
			removeAttribute() {}
			play() {
				s.bad = true;
			}
		};
		const track = { id: "A", title: "A", load: () => load.promise };
		p.connect("owner", { name: "demo", tracks: [track] }, 0);
		p.configureShared("owner", true);
		p.receiver.prepare();
		let command: AbortSignal | undefined;
		p.receiver.ready({
			sampleRate: 48000,
			available: false,
			get epoch() {
				return s.epoch;
			},
			revoke() {},
			requestStart(signal) {
				s.requests++;
				command = signal;
				return token;
			},
			async decode(_, signal, key) {
				s.bad ||= signal !== command || key !== token;
				await decoded.promise;
				return {
					duration: 1,
					position: () => 0,
					play(_a, _b, _c, _d, proof) {
						s.bad ||= proof !== token || signal.aborted || grant.signal.aborted;
						s.starts++;
						return true;
					},
					pause() {},
					quiet() {},
					dispose() {},
				};
			},
		});
		p.execute({ cmd: "append", ids: ["A", "A"] });
		page.visibilityState = "hidden";
		p.control({ cmd: "play" });
		return s;
	},
	async act(s, op) {
		const { p } = s;
		if (op === "load") {
			s.loaded = true;
			s.load.resolve(new Blob([s.bytes]));
		}
		if (op === "decode") {
			s.ready = true;
			s.decoded.resolve();
		}
		if (op === "next" && !s.revoked) p.control({ cmd: "next" });
		if (op === "show") {
			s.page.visibilityState = "visible";
			p.lifecycle();
		}
		if (op === "pause") p.pause();
		if (op === "revoke") p.revokeAccess();
		if (op === "off") p.configureShared("owner", false);
		if (op === "expire") s.grant.abort();
		if (op === "epoch") s.epoch++;
		if (!["next", "load", "decode"].includes(op)) s.revoked = true;
		for (let i = 0; i < 18; i++) await Promise.resolve();
		if (!s.revoked && s.loaded && s.ready) s.expected = 1;
		assert(!s.bad && s.requests === 1, "same-command-proof");
		assert(s.starts === s.expected, "no-late-start");
		if (!s.revoked) assert(p.queue.current === 0, "retain-active-entry");
	},
	observe: (s) => s.starts,
	close: (s) => {
		s.p.disconnect();
		Reflect.deleteProperty(globalThis, "document");
	},
});
export default test({
	id: "hidden",
	hosts: { player },
	maxSteps: 14,
	choices: () => ["load", "decode", "next", "show", "pause", "revoke", "off", "expire", "epoch"].map((x) => choice(x)),
	act(w, op) {
		w.hosts.player.send(op);
	},
});
