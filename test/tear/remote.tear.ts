import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { Player } from "../../player";
import { fixture } from "../flac-fixture";

const settle = async () => {
	for (let i = 0; i < 64; i++) await Promise.resolve();
};
const remote = host({
	async open() {
		globalThis.document = { visibilityState: "visible" };
		const p = new Player();
		const s = { p, at: 0, index: 0, phase: "playing", count: 1, starts: 0, fail: false, ends: [], stale: undefined };
		const bytes = fixture(16);
		const tracks = ["A", "B", "C"].map((id) => ({
			id,
			title: id,
			flac: {
				size: 33554433,
				async read(first, n) {
					assert(!first && n === 262144, "bounded");
					const b = new Uint8Array(n);
					b.set(bytes);
					return b;
				},
			},
			load() {
				throw Error("unbounded");
			},
		}));
		const ticket = (signal) => ({ signal, finish: () => false });
		p.connect("owner", { name: "test", tracks }, 0);
		p.configureShared("owner", true);
		p.receiver.prepare();
		p.receiver.ready({
			epoch: 1,
			available: false,
			sampleRate: 48000,
			revoke() {},
			requestStart: ticket,
			requestSwitch(active, signal) {
				assert(active === s.active, "active-handle");
				return ticket(signal);
			},
			async stream(source, signal, token, offset) {
				const h = {
					duration: source.frames / source.sampleRate,
					position: () => offset,
					play(at, end, _interrupt, _hold, key) {
						assert(!signal.aborted && token === key && offset === at, "single-permit-and-offset");
						if (s.fail) return false;
						s.starts++;
						s.active = h;
						s.ends.push(end);
						return true;
					},
					quiet() {},
					pause() {},
					dispose() {},
				};
				return h;
			},
		});
		p.execute({ cmd: "append", ids: ["A", "B", "C"] });
		document.visibilityState = "hidden";
		p.control({ cmd: "play" });
		await settle();
		s.stale = p.mediaKey;
		assert(p.phase === "playing" && s.starts === 1, "started");
		return s;
	},
	async act(s, op) {
		const { p } = s;
		const send = (action, at) => p.remote(p.mediaKey, action, at);
		const active = s.phase === "playing";
		const before = p.mediaClaim,
			indexBefore = s.index;
		const moved = (index, at) => {
			s.index = index;
			s.at = at;
			s.phase = "playing";
			s.count++;
		};
		if (op === "next" || op === "previous" || op === "voice") {
			const index = s.index + (op === "previous" ? -1 : 1);
			if (op === "voice" && !active) return;
			if (op === "voice") p.control({ cmd: "next" });
			else send(op);
			if (active && index >= 0 && index < 3) moved(index, 0);
		} else if (op === "seek") {
			send("seek", 7);
			if (active) moved(s.index, 7);
			else if (s.phase === "remote") s.at = 7;
		} else if (op === "pause" || op === "stop") {
			send(op);
			if (active || op === "stop") s.phase = op === "pause" ? "remote" : "blocked";
		} else if (op === "play") {
			send(op);
			if (s.phase === "remote") moved(s.index, s.at);
		} else if (op === "end" && active) {
			s.ends.at(-1)();
			if (s.index < 2) moved(s.index + 1, 0);
			else {
				s.phase = "blocked";
				s.at = 0;
			}
		} else if (op === "stale" && s.count > 1) {
			s.ends[0]();
			p.remote(s.stale, "pause");
		} else if (op === "deny") {
			s.fail = true;
			send("next");
		} else if (op === "revoke" || op === "cancel") {
			if (op === "cancel") {
				send("next");
				send("pause");
				if (active) s.phase = "remote";
			} else {
				p.revokeAccess();
				s.phase = "blocked";
			}
		}
		await settle();
		s.fail = false;
		if (active && op === "seek") assert(!!before && p.mediaClaim === before, "keep-seek-claim");
		if (s.index !== indexBefore) assert(p.mediaClaim !== before, "replace-other-claim");
		assert(s.starts === s.count, "authorized-starts");
		assert(p.queue.current === s.index, "exact-occurrence");
		assert(p.position === s.at, "offset");
		assert(p.phase === (s.phase === "playing" ? "playing" : "paused"), "transport");
	},
	observe: (s) => s.starts,
	close(s) {
		s.p.disconnect();
		Reflect.deleteProperty(globalThis, "document");
	},
});
export default test({
	id: "remote",
	hosts: { remote },
	maxSteps: 20,
	choices: () =>
		["next", "previous", "voice", "seek", "pause", "play", "stop", "end", "stale", "deny", "revoke", "cancel"].map(
			(x) => choice(x),
		),
	act(w, x) {
		w.hosts.remote.send(x);
	},
});
