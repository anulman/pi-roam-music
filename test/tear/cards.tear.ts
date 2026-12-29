import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { authorizePlayCard } from "../../play-card.ts";
import { Player } from "../../player.ts";
import { Output } from "../fixture.ts";

const scope = { session: "a", conversation: "main" };
const cards = host({
	open() {
		const player = new Player();
		const out = new Output();
		const grant = { live: true };
		const devices = {
			attachPlayer(offer) {
				grant.offer = offer;
			},
		};
		out.devices = devices;
		player.bindPort("a", () => out);
		player.connect("a", { name: "Test", tracks: [{ id: "a", title: "A", load: async () => new Blob() }] }, 0);
		const close = authorizePlayCard(player, devices, scope, () => grant.live);
		return { player, out, grant, close, linked: true, available: true, queued: false, playing: false };
	},
	act(s, op) {
		const { player, grant, out } = s;
		if (op === "load") {
			player.execute({ cmd: "replace", ids: ["a", "a"] });
			s.queued = true;
			s.playing = false;
		}
		if (op === "clear") {
			player.execute({ cmd: "clear", revision: player.queue.revision });
			s.queued = s.playing = false;
		}
		if (op === "start" && s.queued && s.linked) {
			player.execute({ cmd: "play" });
			s.playing = true;
		}
		if (op === "pause") {
			player.pause();
			s.playing = false;
		}
		if (op === "close") {
			s.close();
			s.available = false;
		}
		if (op === "revoke") {
			grant.live = false;
			s.available = false;
		}
		if (op === "unlink") {
			out.live.abort();
			s.linked = s.available = false;
		}
		const offer = grant.offer(scope);
		assert(!!offer === (s.available && s.queued && !s.playing), "only-permitted-queue");
		assert(!grant.offer({ ...scope, conversation: "other" }), "isolate-conversation");
		assert(!grant.offer({ ...scope, session: "other" }), "isolate-session");
		if (offer) assert(!offer(new Event("click")), "no-scripted-play");
	},
	observe: (s) => s.available,
});
export default test({
	id: "music-card",
	hosts: { cards },
	maxSteps: 20,
	choices: () => ["load", "clear", "start", "pause", "close", "revoke", "unlink"].map((op) => choice(op)),
	act(w, op) {
		w.hosts.cards.send(op);
	},
});
