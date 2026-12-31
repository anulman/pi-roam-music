import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { approvedAudio } from "../../audio-source.ts";
import { output, provider } from "../../output-pins.ts";

function sources(pin: typeof output | typeof provider, mode: string) {
	const running = { kind: "git", url: pin.url, commit: pin.commit, ref: { kind: "commit" } };
	const item = {
		repository: pin.id,
		source: `git:${pin.url.slice(8)}`,
		shadows: [],
		wanted: null,
		admitted: true,
		pinned: true,
		case: "current",
		state: { kind: "ready" },
		pending: null,
		running,
	};
	switch (mode) {
		case "missing":
			return [];
		case "duplicate":
			return [item, item];
		case "changed":
			return [{ ...item, case: "changed" }];
		case "tag":
			return [{ ...item, running: { ...running, ref: { kind: "tag", name: "release" } } }];
		case "replaced":
			return [{ ...item, running: { ...running, commit: "0".repeat(40) } }];
		case "other":
			return [{ ...item, running: { ...running, url: `${pin.url}-other` } }];
		case "off":
			return [{ ...item, admitted: false }];
		case "pending":
			return [{ ...item, pending: { kind: "remove", why: "uninstall" } }];
		default:
			return [item];
	}
}
const pins = host({
	open: () => ({ audio: "ready", voice: "ready" }),
	act(s, { name, mode }) {
		s[name] = mode;
		const installed = [...sources(output, s.audio), ...sources(provider, s.voice)];
		assert(
			approvedAudio({ kind: "ready", sources: installed, updateChecks: null }) === (s.audio === "ready"),
			"exact-audio-independent-of-voice",
		);
	},
	observe: (s) => s,
});
export default test({
	id: "pins",
	hosts: { pins },
	maxSteps: 12,
	choices: () =>
		["audio", "voice"].flatMap((name) =>
			["ready", "missing", "duplicate", "changed", "tag", "replaced", "other", "off", "pending"].map((mode) =>
				choice({ name, mode }),
			),
		),
	act(w, op) {
		w.hosts.pins.send(op);
	},
});
