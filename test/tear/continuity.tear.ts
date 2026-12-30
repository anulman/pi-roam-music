import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { Player } from "../../player.ts";
import { bind } from "../fixture.ts";

const playback = host({
	open() {
		const player = new Player();
		const out = bind(player);
		player.connect(
			"owner",
			{ name: "test", remembered: true, tracks: [{ id: "x", title: "x", load: async () => new Blob(["a"]) }] },
			0,
		);
		player.guard("guard");
		player.confirmAccess(player.epoch(), out);
		player.execute({ cmd: "replace", ids: ["x", "x", "x"] });
		player.select(1, true);
		out.report("suspended", 42);
		return { player, out, items: out.items!, attached: true, connected: true, library: true, access: true, epoch: 0 };
	},
	async act(s, op) {
		const { player, out, items } = s;
		switch (op) {
			case "cut":
				if (s.connected) {
					player.transport(false);
					s.epoch++;
					s.connected = s.access = s.library = false;
				}
				break;
			case "connect":
				s.connected = true;
				player.transport(true);
				break;
			case "library":
				if (s.connected) {
					s.library = true;
					player.checked(s.epoch, true);
				}
				break;
			case "restore":
				if (s.connected) {
					s.access = true;
					player.confirmAccess(s.epoch, out);
				}
				break;
			case "late":
				player.checked(s.epoch - 1, true);
				player.confirmAccess(s.epoch - 1, out);
				break;
			case "pause":
				player.pause();
				break;
			case "revoke":
				s.attached = false;
				player.revokeAccess();
				break;
			case "close":
				s.attached = false;
				out.live.abort();
				break;
			case "deny":
				if (s.connected && !s.library) {
					s.attached = false;
					player.checked(s.epoch, false);
				}
				break;
		}
		const available = s.attached && s.connected && s.library && s.access;
		for (const item of Object.values(items)) {
			assert(item.available() === available, "no authority without independent proofs");
			const ok = await item.read(0, 1, new AbortController().signal).then(
				() => true,
				() => false,
			);
			assert(ok === available, "provider requires authority");
		}
		assert(player.queue.current === 1, "queue unchanged");
		assert(out.commands.filter((cmd) => cmd.type === "play").length === 1, "no replay");
	},
	observe: (s) => s.attached,
});
export default test({
	id: "music-continuity",
	hosts: { playback },
	maxSteps: 25,
	choices: () =>
		["cut", "connect", "restore", "library", "pause", "late", "deny", "revoke", "close"].map((op) => choice(op)),
	act(w, op) {
		w.hosts.playback.send(op);
	},
});
