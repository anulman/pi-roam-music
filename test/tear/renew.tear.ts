import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { Expired, restoreDropbox } from "../../providers/cloud/dropbox.ts";

const service = host({
	open: () => ({}),
	act: async (_, cmd) => {
		const backup = globalThis.fetch;
		const outer = new AbortController();
		const gate = Promise.withResolvers<void>(),
			started = Promise.withResolvers<void>();
		let n = 0,
			resource = 0;
		const grant = { appKey: "testing", refresh: "fake" };
		globalThis.fetch = async (url, o) => {
			o.signal.throwIfAborted();
			if (String(url).endsWith("/token")) {
				n++;
				if (n === 2) {
					started.resolve();
					await gate.promise;
					if (cmd === "invalid") return Response.json({ error: "invalid_grant" }, { status: 400 });
					if (cmd === "retry") return new Response(null, { status: 503 });
				}
				return Response.json({ access_token: `t${n}`, expires_in: n === 1 && cmd === "near" ? 20 : 3600 });
			}
			resource++;
			if (resource > 1 && o.headers.get("Authorization") === "Bearer t1") return new Response(null, { status: 401 });
			return Response.json({
				entries: [{ ".tag": "file", name: "mock.wav", size: 1, rev: "abc123456" }],
				has_more: false,
			});
		};
		try {
			const lib = await restoreDropbox(grant, outer.signal);
			const stop = new AbortController();
			const maybe = cmd === "partial" ? lib.tracks[0].file.read(0, 1, stop.signal) : lib.refresh();
			const done = Promise.allSettled([maybe, lib.refresh(), lib.refresh()]);
			await started.promise;
			if (cmd === "cancel") outer.abort();
			if (cmd === "disconnect") lib.dispose();
			if (cmd === "partial") stop.abort();
			gate.resolve();
			const result = await done;
			assert(n === 2, "single renewal");
			const reasons = result.filter((x) => x.status === "rejected").map((x) => x.reason);
			if (cmd === "invalid")
				assert(reasons.length === 3 && reasons.every((e) => e instanceof Expired), "invalid_grant propagates");
			else if (cmd === "retry") {
				assert(reasons.length === 3 && reasons.every((e) => !(e instanceof Expired)), "transient not expired");
				await lib.refresh();
				assert(n === 3, "retry ok");
			} else if (cmd === "partial")
				assert(reasons.length === 1 && reasons[0].name === "AbortError", "track stop leaves shared renewal usable");
			else if (["cancel", "disconnect"].includes(cmd))
				assert(reasons.length === 3 && reasons.every((e) => e.name === "AbortError"), "cancel stops all pending");
			else assert(!reasons.length, "all renew");
			lib.dispose();
		} finally {
			globalThis.fetch = backup;
		}
	},
	observe: () => ({}),
	close: () => {},
});
const cases = ["normal", "cancel", "invalid", "retry", "disconnect", "partial", "near"];
export default test({
	id: "renew",
	hosts: { service },
	maxSteps: 14,
	state: () => ({}),
	choices: ({ step }) => (step <= cases.length ? [cases[step - 1]] : cases).map((x) => choice(x)),
	act({ hosts }, cmd) {
		hosts.service.send(cmd);
	},
	check() {},
});
