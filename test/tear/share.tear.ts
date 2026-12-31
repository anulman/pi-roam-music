import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { sharePage } from "../../commands/jukebox.ts";
import { Shares } from "../../commands/share.ts";

const room = host({
	open() {
		const pool = new Shares();
		const owner = {
			person: "A",
			signIn: "login",
			incarnation: "page",
			valid: () => true,
			demand: () => {},
			release: () => {},
		};
		const start = () =>
			pool.start(
				"room",
				{ key: "track", insertedAt: 3, revision: 3, nonce: "n", guard: "g", size: 10 ** 12, type: "wav" },
				owner,
				() => {},
			);
		let id = start();
		const current = () => pool.sources.get("room")!;
		let token = "";
		let usable = false;
		const waits = new Map<number, { index: number; abort: AbortController }>();
		function step({ op, i }) {
			const source = current();
			if (op === "publish") {
				pool.end(source);
				waits.clear();
				usable = false;
				id = start();
			} else if (op === "ticket") {
				const path = pool.issue(
					source,
					{ id, start: i * sharePage, count: 3, write: false },
					"viewer",
					"g",
					"reader",
				);
				if (path) {
					token = path;
					usable = true;
				}
			} else if (op === "take") {
				const login = i === 0 ? "viewer" : "copy";
				const ticket = pool.take(token, login);
				assert(!!ticket === (i === 0 && usable), "one-use exact login");
				if (ticket) {
					pool.running.delete(ticket);
					usable = false;
					assert(ticket.id === id, "no cross-share reads");
				}
			} else {
				const abort = new AbortController();
				waits.get(i)?.abort.abort();
				waits.delete(i);
				if (op !== "cancel") {
					const index = op === "same" ? 0 : i;
					waits.set(i, { abort, index });
					void source.read(
						{ id, start: index * sharePage, count: 2, write: false },
						() => pool.sources.get("room") === source,
						abort.signal,
					);
				}
			}
			const pages = new Set([...waits.values()].map((r) => r.index * sharePage));
			assert(
				current().requests.size === pages.size && [...pages].every((x) => current().requests.has(x)),
				"one request per page with at least one listener",
			);
		}
		return { step, end: () => pool.end(current()) };
	},
	act: (s, a) => s.step(a),
	observe: () => 0,
	close: (s) => s.end(),
});
export default test({
	id: "relay",
	hosts: { room },
	maxSteps: 24,
	choices: () =>
		["ticket", "take", "same", "seek", "cancel", "publish"].flatMap((op) => [0, 1, 2].map((i) => choice({ op, i }))),
	act(w, a) {
		w.hosts.room.send(a);
	},
});
