import { assert, choice, expect, host, test } from "@anomaly/tear/mbt";
import { Queue } from "../../queue";

const tracks = ["A", "B", "C"].map((id) => ({ id, title: id, load: async () => new Blob() }));
const q = host({
	open() {
		const q = new Queue();
		q.edit({ cmd: "replace", ids: ["A", "B", "C", "B"] }, tracks);
		q.cue(1);
		return { queue: q, order: [0, 1, 2, 3] };
	},
	act({ queue: q, order }, a) {
		const before = q.revision;
		const result = q.edit(
			{ cmd: "move", position: a.from, to: a.to, revision: a.stale ? before - 1 : before },
			tracks,
		);
		assert(a.stale ? result === "stale" : result === undefined, "edit-result");
		if (a.stale) assert(q.revision === before, "reject-stale");
		else order.splice(a.to, 0, ...order.splice(a.from, 1));
		assert(q.current === order.indexOf(1), "keep-selected-occurrence");
	},
	observe: ({ queue: q }) => ({ ids: q.entries.map((x) => x.id), current: q.track?.id }),
});
export default test({
	id: "reorder",
	hosts: { q },
	maxSteps: 10,
	concurrency: 2,
	choices: () => Array.from({ length: 16 }, (_, i) => choice({ from: i % 4, to: Math.floor(i / 4), stale: i === 1 })),
	act(w, a) {
		w.hosts.q.send(a);
	},
	check(w) {
		const s = w.snapshots.q;
		expect(s.current, "keep-track").toEqual("B");
		expect([...s.ids].sort(), "keep-library").toEqual(["A", "B", "B", "C"]);
	},
});
