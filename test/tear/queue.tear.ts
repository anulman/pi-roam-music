import { assert, choice, expect, host, test } from "@anomaly/tear/mbt";
import { Queue } from "../../queue";

const tracks = ["A", "B", "C"].map((id) => ({ id, title: id, load: async () => new Blob() }));
const q = host({
	open() {
		const q = new Queue();
		q.edit({ cmd: "replace", ids: ["A", "B", "C"] }, tracks);
		q.cue(1);
		return q;
	},
	act(q, a) {
		const before = q.revision;
		const result = q.edit(
			{ cmd: "move", position: a.from, to: a.to, revision: a.stale ? before - 1 : before },
			tracks,
		);
		assert(a.stale ? result === "stale" : result === undefined, "edit-result");
		if (a.stale) assert(q.revision === before, "reject-stale");
	},
	observe: (q) => ({ ids: q.entries.map((x) => x.id), current: q.track?.id }),
});
export default test({
	id: "reorder",
	hosts: { q },
	maxSteps: 10,
	concurrency: 2,
	choices: () => [choice({ from: 0, to: 2 }), choice({ from: 2, to: 0 }), choice({ from: 1, to: 0, stale: true })],
	act(w, a) {
		w.hosts.q.send(a);
	},
	check(w) {
		const s = w.snapshots.q;
		expect(s.current, "keep-track").toEqual("B");
		expect([...s.ids].sort(), "keep-library").toEqual(["A", "B", "C"]);
	},
});
