import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { local } from "../../local.ts";
import { Queue } from "../../queue.ts";
import { WindowedQueue } from "../../selection.ts";

const tracks = [
	local([new File([new Uint8Array([0, 1, 2])], "A.wav")]).tracks[0],
	{
		id: "B",
		title: "B",
		type: "wav",
		file: {
			size: 3,
			async read(at, n) {
				return new Uint8Array(n).fill(1 + at);
			},
		},
	},
	{
		id: "C",
		title: "C",
		type: "wav",
		async load() {
			return new Blob([new Uint8Array([2, 3, 4])]);
		},
	},
];
const library = host({
	open() {
		const queue = new Queue();
		queue.restore([tracks[0], tracks[0], tracks[1], tracks[2]], 0);
		return { queue, window: new WindowedQueue(queue), model: [0, 0, 1, 2], index: 0, expired: [] };
	},
	async act(s, op) {
		const { window, queue, model } = s;
		const before = window.selection();
		if (op === "edit") {
			model.splice(s.index + 1, 0, 2);
			queue.edit({ cmd: "insertNext", ids: ["C"] }, tracks);
			window.update(queue);
		}
		if (op === "next" || op === "previous") {
			const step = op === "next" ? 1 : -1;
			const to = model[s.index + step];
			assert(!!before[op] === (to !== undefined), "edge");
			if (to !== undefined) {
				assert(window.move(queue, before[op].id), "navigate");
				s.index += step;
				assert(window.id === before[op].id, "selection");
			}
		}
		if (op === "stale" && s.expired.length) assert(!window.move(queue, s.expired.at(-1).id), "reject-expired");
		if (op === "reset") {
			window.close();
			s.window = new WindowedQueue(queue);
		}
		const after = s.window.selection();
		const active = Object.values(after).filter(Boolean);
		assert(new Set(active.map((t) => t.id)).size === active.length, "distinct-occurrences");
		assert(
			queue.current === s.index &&
				(await after.current.read(1, 1, new AbortController().signal))[0] === model[s.index] + 1,
			"content",
		);
		const get = after.current.blob;
		assert(!!get === (model[s.index] !== 1), "only-materialized-sources");
		if (get) {
			const media = await get(new AbortController().signal);
			assert(media.type === "audio/wav", "media-blob");
			assert(new Uint8Array(await media.arrayBuffer())[1] === model[s.index] + 1, "blob-bytes");
		}
		for (const old of Object.values(before)) if (old && !active.includes(old)) s.expired.push(old);
		const revoked = s.expired.at(-1);
		if (revoked?.blob) {
			let aborted = false;
			try {
				await revoked.blob(new AbortController().signal);
			} catch (error) {
				aborted = error instanceof DOMException && error.name === "AbortError";
			}
			assert(aborted, "revoked-blob");
		}
		if (revoked)
			assert(
				await revoked.read(0, 1, new AbortController().signal).then(
					() => false,
					() => true,
				),
				"revoked-read",
			);
	},
	observe: (s) => s.index,
});
export default test({
	id: "provider",
	hosts: { library },
	maxSteps: 20,
	choices: () => ["next", "previous", "edit", "reset", "stale"].map((op) => choice(op)),
	act(w, c) {
		w.hosts.library.send(c);
	},
});
