import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { RangeBudget } from "../../native-frame.ts";

const chunk = 262144;
const ranges = host({
	open() {
		const s = { reads: 0, expected: 0, pages: 8, time: 0, budget: null };
		s.budget = new RangeBudget({
			size: chunk * 64,
			async read(_at, n, signal) {
				signal.throwIfAborted();
				s.reads++;
				return new Uint8Array(n);
			},
		});
		return s;
	},
	async act(s, c) {
		if (c === "play") {
			s.pages = Math.min(Math.max(8, s.pages), s.pages + 1);
			s.budget.advance(++s.time, 256);
		}
		if (c === "seek") {
			s.pages = 32;
			s.time = s.time === 91 ? 17 : 91;
			s.budget.advance(s.time, 256, true);
		}
		if (c === "pause") s.budget.advance(s.time, 256);
		if (c === "invalid" || c === "revoked" || c === "read" || c === "burst") {
			const stop = new AbortController();
			if (c === "revoked") stop.abort();
			const n = c === "burst" ? 9 : 1;
			const pending = Array.from({ length: n }, (_, i) =>
				s.budget.read(i * chunk, c === "invalid" ? chunk + 1 : chunk, stop.signal).then(
					() => true,
					() => false,
				),
			);
			const count = c === "invalid" || c === "revoked" ? 0 : Math.min(s.pages, n);
			for (let i = 0; i < 60; i++) await Promise.resolve();
			stop.abort();
			const results = await Promise.all(pending);
			assert(results.filter(Boolean).length === count, "bounded-completion");
			s.pages -= count;
			s.expected += count;
		}
		assert(s.reads === s.expected, "no-extra-fetch");
	},
	observe: (s) => s.reads,
});
export default test({
	id: "range",
	hosts: { ranges },
	maxSteps: 14,
	choices: () =>
		["seek", "read", "invalid", "revoked", "burst", "pause", "play"].map((choiceValue) => choice(choiceValue)),
	act(w, c) {
		w.hosts.ranges.send(c);
	},
});
