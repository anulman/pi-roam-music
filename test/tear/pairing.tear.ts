import { choice, expect, host, test } from "@anomaly/tear/mbt";
import { Pairings } from "../../jukebox-client";

const row = { key: "a", title: "sample", duration: 0, insertedAt: 1 };
const other = { ...row, key: "b" };
const tracks = ["first", "next"].map((id) => ({ id, title: row.title, load: async () => new Blob() }));
const local = host({
	open() {
		return { pairs: new Pairings(), selected: -1, revision: 1, title: "sample", fresh: true };
	},
	act(s, a) {
		switch (a.op) {
			case "bind":
				s.selected = a.track;
				s.pairs.pair(row, tracks[a.track]);
				break;
			case "remove":
				s.pairs.retain([other]);
				s.selected = -1;
				break;
			case "replace":
				s.revision++;
				break;
			case "rename":
				s.title = "other";
				break;
			case "refresh":
				s.fresh = false;
				break;
			case "nearby":
				s.pairs.pair(other, tracks[0]);
				break;
		}
	},
	observe(s) {
		const library = { name: "test", tracks: s.fresh ? tracks : tracks.map((t) => ({ ...t })) };
		const item = { ...row, insertedAt: s.revision, title: s.title };
		return {
			actual: s.pairs.resolve(item, library)?.id ?? "",
			expected: s.fresh && s.revision === 1 && s.title === row.title ? (tracks[s.selected]?.id ?? "") : "",
		};
	},
});
export default test({
	id: "local-occurrence",
	hosts: { local },
	maxSteps: 15,
	concurrency: 2,
	choices: () => [
		choice({ op: "bind", track: 0 }),
		choice({ op: "bind", track: 1 }),
		choice({ op: "remove" }),
		choice({ op: "replace" }),
		choice({ op: "rename" }),
		choice({ op: "refresh" }),
		choice({ op: "nearby" }),
	],
	act(w, a) {
		w.hosts.local.send(a);
	},
	check(w) {
		const s = w.snapshots.local;
		expect(s.actual, "only-exact-current-recording").toEqual(s.expected);
	},
});
