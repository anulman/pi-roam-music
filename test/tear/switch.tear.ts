import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { sameCue, unchanged } from "../../jukebox-client.ts";

const row = { key: "song", insertedAt: 11, title: "same" };
const initial = { queue: [row], index: 0, guard: "grant", barrier: "stop", revision: 11, epoch: 1, pos: 0 };
const cues = host({
	open() {
		return { view: initial, canResume: true, canSwitch: true };
	},
	act(state, op) {
		const current = state.view;
		if (op === "advance") state.view = { ...current, pos: current.pos + 50 };
		if (op === "reorder") state.view = { ...current, revision: current.revision + 1 };
		if (op === "seek") state.view = { ...current, epoch: current.epoch + 1 };
		if (op === "grant" || op === "stop") {
			const field = op === "grant" ? "guard" : "barrier";
			state.view = { ...current, [field]: `${current[field]}!` };
		}
		if (op === "replace" || op === "next")
			state.view = {
				...current,
				queue: current.queue.map((item) =>
					op === "replace" ? { ...item, insertedAt: item.insertedAt + 1 } : { ...item, key: `${item.key}!` },
				),
			};
		if (op === "clear") state.view = { ...current, queue: [], index: -1 };
		if (op !== "advance") state.canSwitch = false;
		if (!["advance", "seek", "reorder"].includes(op)) state.canResume = false;
		assert(unchanged(initial, state.view) === state.canSwitch, "handoff-fence");
		assert(sameCue(initial, state.view) === state.canResume, "manual-resume-fence");
	},
	observe: (state) => state.canSwitch,
});
export default test({
	id: "switch-fences",
	hosts: { cues },
	maxSteps: 12,
	concurrency: 2,
	choices: () =>
		["advance", "reorder", "seek", "grant", "stop", "replace", "next", "clear"].map((value) => choice(value)),
	act(w, op) {
		w.hosts.cues.send(op);
	},
});
