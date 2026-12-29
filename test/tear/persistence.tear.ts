import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { Queue } from "../../queue";
import { identify, restoreQueue, snapshot } from "../../queue-memory";

const q = host({
	open() {
		const state = { items: ["A", "B", "A", "C"], cue: 2, seconds: 15 };
		return { saved: structuredClone(state), model: state };
	},
	act(s, a) {
		const tracks = ["C", "B", "A"]
			.filter((k) => k !== a.missing)
			.map((k) => {
				const t = {
					id: crypto.randomUUID(),
					title: "same",
					load: async () => {
						throw Error("unexpected load");
					},
				};
				identify(t, k);
				return t;
			});
		const next = restoreQueue(s.saved, tracks);
		const queue = new Queue();
		queue.restore(next.entries, next.cue);
		const m = s.model;
		const before = m.cue;
		if (m.items[before] === a.missing && a.missing) m.cue = -1;
		else if (before >= 0) m.cue = m.items.slice(0, before).filter((k) => k !== a.missing).length;
		m.items = m.items.filter((k) => k !== a.missing);
		if (a.op === "rotate" && m.items.length > 1) {
			queue.edit({ cmd: "move", position: 0, to: m.items.length - 1, revision: queue.revision }, tracks);
			m.items.push(m.items.shift());
			if (m.cue >= 0) m.cue = (m.cue + m.items.length - 1) % m.items.length;
		}
		if (a.op === "clear") {
			queue.edit({ cmd: "clear", revision: queue.revision }, tracks);
			m.items = [];
			m.cue = -1;
		}
		if (a.op === "append") {
			queue.edit({ cmd: "append", ids: [tracks[0].id] }, tracks);
			m.items.push("C");
		}
		if (m.cue < 0) m.seconds = 0;
		s.saved = snapshot(queue, next.seconds);
	},
	observe: (s) => ({ ok: JSON.stringify(s.saved) === JSON.stringify(s.model) }),
});
export default test({
	id: "reconnect",
	hosts: { q },
	maxSteps: 24,
	concurrency: 2,
	choices: () => [
		choice({ op: "rotate" }),
		choice({ op: "append" }),
		choice({ op: "clear" }),
		choice({ op: "restore", missing: "A" }),
		choice({ op: "restore", missing: "B" }),
		choice({ op: "restore" }),
	],
	act(w, a) {
		w.hosts.q.send(a);
	},
	check(w) {
		assert(w.snapshots.q.ok, "same-duplicate");
	},
});
