import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { SpeechGain } from "../../duck.ts";

const gain = host({
	open() {
		globalThis.AudioContext = class {};
		const g = new SpeechGain(
			() => {},
			() => {},
		);
		return { g, enabled: false, present: false, speaking: false };
	},
	act(s, c) {
		const { g } = s;
		if (c === "on") {
			g.enable(true);
			s.enabled = s.present;
		} else if (c === "off") {
			g.disable();
			s.enabled = false;
		} else if (c === "removed") {
			g.activity(undefined);
			s.present = false;
			s.enabled = false;
			s.speaking = false;
		} else {
			s.present = true;
			s.speaking = c !== "quiet";
			g.activity({ userSpeaking: c === "user" || c === "overlap", agentSpeaking: c === "agent" || c === "overlap" });
		}
		assert(s.present === g.available, "registry-presence");
		assert(s.enabled === g.enabled, "opt-in-required");
		if (!s.enabled) assert(!g.quiet, "no-duck-when-off");
		if (s.speaking && s.enabled) assert(g.quiet, "either-speaker");
	},
	observe: (s) => ({ present: s.g.available, quiet: s.g.quiet }),
	close: (s) => s.g.dispose(),
});
export default test({
	id: "native",
	hosts: { gain },
	maxSteps: 30,
	concurrency: 2,
	choices: () => ["user", "agent", "overlap", "quiet", "removed", "on", "off"].map((v) => choice(v)),
	act(w, c) {
		w.hosts.gain.send(c);
	},
	check(w) {
		assert(w.snapshots.gain.present || !w.snapshots.gain.quiet, "no-stale-duck");
	},
});
