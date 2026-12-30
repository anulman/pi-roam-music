import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { offers } from "../../commands/offers.ts";

const browser = host({
	open() {
		const inbox = offers();
		const original = inbox.connect("chat", "owner", () => {});
		const elsewhere = inbox.connect("elsewhere", "owner", () => {});
		return { inbox, original, elsewhere, tab: original, seen: [], live: null, other: null };
	},
	act(s, op) {
		const { inbox, seen } = s;
		if (op === "ask" || op === "foreign" || op === "other-chat") {
			const id = inbox.offer(op === "other-chat" ? "elsewhere" : "chat", op === "foreign" ? "guest" : "owner");
			seen.push(id);
			if (op === "ask" && !s.other) s.live = id;
			assert(s.elsewhere.claim(id) === (op === "other-chat"), "chat-scope");
		}
		if (op === "toggle-extra-tab") {
			if (s.other) {
				s.other.close();
				s.other = null;
			} else s.other = inbox.connect("chat", "owner", () => {});
			s.live = null;
		}
		if (op === "reload") {
			s.tab.close();
			s.tab = inbox.connect("chat", "owner", () => {});
			s.live = null;
		}
		if (op === "claim" || op === "replay") {
			const id = op === "claim" ? seen.at(-1) : seen[0];
			if (!id) return;
			assert(!s.other?.claim(id), "copied-page");
			if (s.original !== s.tab) assert(!s.original.claim(id), "retired-page");
			assert(s.tab.claim(id) === (s.live === id), "only-current-unanswered-card");
			if (s.live === id) s.live = null;
		}
	},
	observe: (s) => !!s.live,
});
export default test({
	id: "music-access-offers",
	hosts: { browser },
	maxSteps: 24,
	choices: () =>
		["ask", "foreign", "other-chat", "toggle-extra-tab", "reload", "claim", "replay"].map((op) => choice(op)),
	act(w, op) {
		w.hosts.browser.send(op);
	},
});
