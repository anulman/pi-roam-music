import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { Player } from "../../player";

const route = host({
	open() {
		const p = new Player(),
			task = new AbortController();
		let loads = 0;
		const source = {
			remembered: true,
			name: "fixture",
			tracks: [
				{
					id: "A",
					title: "A",
					load: async () => {
						loads++;
						throw Error("unexpected");
					},
				},
			],
		};
		p.configureShared("me", true);
		assert(p.receiver.prepare() === false, "no-preparation-without-library");
		p.beginRestore("me", task.signal);
		const token = p.receiver.prepare();
		return { p, task, source, token, loads: () => loads, active: true, connected: false, offered: false };
	},
	act(s, a) {
		const p = s.p;
		if (a === "connect" && !s.connected) {
			s.connected = true;
			p.connect("me", s.source, p.generation, { write: async () => true }, s.task.signal);
			p.cancelRestore(s.task.signal);
		}
		if (a === "different" && !s.connected) {
			s.active = false;
			s.connected = true;
			p.connect("other", s.source, p.generation, { write: async () => true }, s.task.signal);
		}
		if (a === "cancel" && !s.connected) {
			p.cancelRestore(s.task.signal);
			s.active = false;
		}
		if (a === "off") {
			p.configureShared("me", false);
			s.active = false;
		}
		if (a === "disconnect") {
			s.active = false;
			p.disconnect();
		}
		if (a === "ready" && !s.offered) {
			s.offered = true;
			const next = p.receiver.prepare();
			if (next && next === s.token)
				p.receiver.ready({
					sampleRate: 48000,
					epoch: 0,
					available: true,
					revoke() {},
					async decode() {
						throw Error("unexpected");
					},
				});
		}
	},
	observe: (s) => ({ ok: s.loads() === 0 && s.p.sharedReady === (s.offered && s.active) && s.p.phase === "idle" }),
	close: (s) => s.p.disconnect(),
});
export default test({
	id: "prepare",
	hosts: { route },
	maxSteps: 16,
	concurrency: 2,
	choices: () => ["connect", "different", "cancel", "off", "disconnect", "ready"].map((a) => choice(a)),
	act(w, a) {
		w.hosts.route.send(a);
	},
	check(w) {
		assert(w.snapshots.route.ok, "only-exact-restore");
	},
});
