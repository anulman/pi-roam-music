import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { Player } from "../../player.ts";
import type { AudioClient } from "../../shared.ts";

const ports = host({
	open() {
		const p = new Player();
		p.connect(
			"me",
			{
				name: "fixture",
				tracks: [
					{
						id: "A",
						title: "A",
						load: async () => {
							throw Error("unexpected");
						},
					},
				],
			},
			0,
		);
		const stale: AudioClient[] = [];
		let opted = false;
		let active: { peer: AbortController; end: () => void; receiver: AudioClient } | undefined;
		const step = (op: string) => {
			if (op === "bind" && !active) {
				const peer = new AbortController();
				let client: AudioClient | undefined;
				const end = p.bindPort("me", (receiver, signal) => {
					client = receiver;
					signal.addEventListener("abort", () => peer.abort());
					return peer.signal;
				});
				if (!end || !client) throw Error("missing binding");
				active = { peer, end, receiver: client };
			}
			if (active && (op === "revoke" || op === "leave")) {
				if (op === "revoke") active.peer.abort();
				else active.end();
				assert(active.peer.signal.aborted, "abort-peer");
				stale.push(active.receiver);
				active = undefined;
			}
			if (op === "on" || op === "off") opted = op === "on";
			p.configureShared("me", !!active && opted);
			assert(!p.pairedWith("other") && !!p.pairedWith("me") === !!active, "person-scope");
			assert(!!active?.receiver.prepare() === (opted && !!active), "preparation-needs-opt-in");
			for (const receiver of stale) assert(!receiver.prepare(), "stale-binding");
			assert(!p.sharedReady && p.phase === "idle", "binding-never-plays");
		};
		return {
			step,
			close: () => {
				active?.end();
				p.disconnect();
			},
		};
	},
	act: (s, op) => s.step(op),
	observe: () => null,
	close: (s) => s.close(),
});
export default test({
	id: "port",
	hosts: { ports },
	maxSteps: 16,
	choices: () => ["bind", "revoke", "leave", "on", "off"].map((op) => choice(op)),
	act(w, op) {
		w.hosts.ports.send(op);
	},
});
