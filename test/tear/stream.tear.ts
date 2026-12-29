import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { Player } from "../../player";
import { fixture } from "../flac-fixture";

const player = host({
	open() {
		const p = new Player();
		globalThis.document = { visibilityState: "visible" };
		const header = Promise.withResolvers(),
			pull = Promise.withResolvers(),
			grant = new AbortController();
		const token = { signal: grant.signal, finish: () => false };
		const s = {
			p,
			header,
			pull,
			grant,
			ranges: 0,
			whole: 0,
			started: 0,
			stopped: false,
			loaded: false,
			ready: false,
			canceled: false,
			expected: false,
			invalid: false,
		};
		const track = {
			id: "A",
			title: "A",
			load() {
				s.whole++;
				throw Error("whole");
			},
			flac: {
				size: 40 * 1024 * 1024,
				async read(at, count) {
					s.ranges++;
					s.invalid ||= at !== 0 || count !== 262144;
					await header.promise;
					const bytes = new Uint8Array(count);
					bytes.set(fixture(16));
					return bytes;
				},
			},
		};
		p.connect("owner", { name: "demo", tracks: [track] }, 0);
		p.configureShared("owner", true);
		p.receiver.prepare();
		let command: AbortSignal | undefined;
		p.receiver.ready({
			epoch: 1,
			sampleRate: 48000,
			available: false,
			revoke() {},
			requestStart(signal) {
				command = signal;
				return token;
			},
			async decode() {
				s.invalid = true;
				throw Error();
			},
			async stream(source, signal, key) {
				s.invalid ||= signal !== command || key !== token || source.channels !== 2;
				const pcm = await source.read(0, 44100, signal);
				s.invalid ||= pcm[0][4096] !== 1 / 32768 || pcm[1][12] !== -1 / 32768;
				await pull.promise;
				return {
					duration: source.frames / 44100,
					position: () => 0,
					play(_a, _b, _c, _d, proof) {
						s.invalid ||= proof !== token || signal.aborted || grant.signal.aborted;
						s.started++;
						return true;
					},
					pause() {
						s.stopped = true;
					},
					quiet() {},
					dispose() {
						s.stopped = true;
					},
				};
			},
		});
		p.execute({ cmd: "append", ids: ["A", "A"] });
		document.visibilityState = "hidden";
		p.control({ cmd: "play" });
		return s;
	},
	async act(s, op) {
		const { p } = s;
		if (op === "range") {
			s.loaded = true;
			s.header.resolve();
		}
		if (op === "pull") {
			s.ready = true;
			s.pull.resolve();
		}
		if (op === "next") p.control({ cmd: "next" });
		if (op === "pause") p.pause();
		if (op === "revoke") p.revokeAccess();
		if (op === "off") p.configureShared("owner", false);
		if (op === "expire" && !s.expected) s.grant.abort();
		if (["pause", "revoke", "off"].includes(op) || (!s.expected && op === "expire")) s.canceled = true;
		for (let i = 0; i < 128; i++) await Promise.resolve();
		if (s.loaded && s.ready && !s.canceled) s.expected = true;
		assert(s.whole === 0 && s.ranges === 1, "one-bounded-page");
		assert(!s.invalid && s.started === Number(s.expected), "first-pcm-only-after-live-admission");
		if (s.expected && s.canceled) assert(s.stopped, "stop-active-on-loss");
	},
	observe: (s) => s.started,
	close: (s) => {
		s.p.disconnect();
		Reflect.deleteProperty(globalThis, "document");
	},
});
export default test({
	id: "stream",
	hosts: { player },
	maxSteps: 14,
	choices: () => ["range", "pull", "next", "pause", "revoke", "off", "expire"].map((x) => choice(x)),
	act(w, op) {
		w.hosts.player.send(op);
	},
});
