import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { Sender } from "../../relay.ts";

const relay = host({
	open() {
		const reads = [];
		const file = {
			size: 4096,
			slice(start, end) {
				assert(start === 0 && end === 4096, "range");
				return {
					arrayBuffer() {
						const data = Promise.withResolvers();
						reads.push(data);
						return data.promise;
					},
				};
			},
		};
		const grant = new AbortController();
		return {
			sender: new Sender(file, grant.signal),
			grant,
			reads,
			current: undefined,
			closed: false,
			serial: 0,
			lost: 0,
			tickets: 0,
		};
	},
	async act(s, op) {
		if (s.closed) return;
		const demand = () =>
			s.sender.serve(
				"current",
				s.current ? [s.current] : [],
				async (request) => {
					assert(request.request === s.current?.request, "request-still-current");
					s.tickets++;
					return "";
				},
				(lost) => {
					if (lost) s.lost++;
				},
			);
		if (op === "ask" && !s.current) {
			s.current = { id: "current", start: 0, count: 4096, request: String(++s.serial) };
			const before = s.reads.length;
			demand();
			if (s.reads.length > before) s.current.data = s.reads.at(-1);
		}
		if (op === "repeat") demand();
		if (op === "cancel") {
			s.current = undefined;
			demand();
		}
		if (op === "stop" || op === "revoke") {
			if (op === "stop") s.sender.close();
			else s.grant.abort();
			s.current = undefined;
			s.closed = true;
		}
		const read = s.reads[0];
		const live = !!read && s.current?.data === read;
		const before = s.tickets;
		if (read && (op === "lost" || op === "finish" || s.closed)) {
			s.reads.shift();
			if (op === "lost") read.reject();
			else read.resolve(new ArrayBuffer(4096));
			for (let n = 0; n < 12; n++) await Promise.resolve();
			assert(s.tickets === before + Number(live && op === "finish"), "no-late-transfer");
			assert(s.lost === Number(live && op === "lost"), "revoke-only-local-loss");
			if (s.lost) s.closed = true;
			if (s.current && !s.current.data) s.current.data = s.reads.at(-1);
		}
		assert(s.reads.length <= 4, "file-pressure");
	},
	observe: (s) => s.closed,
});
export default test({
	id: "relay-pages",
	hosts: { relay },
	maxSteps: 24,
	choices: () => ["ask", "repeat", "cancel", "lost", "finish", "stop", "revoke"].map((op) => choice(op)),
	act(w, op) {
		w.hosts.relay.send(op);
	},
});
