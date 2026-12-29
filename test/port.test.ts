import assert from "node:assert/strict";
import test from "node:test";
import { createHost } from "@earendil-works/chord";
import {
	contribute,
	BACKGROUND_CONTEXT as ctx,
	defineFacet,
	type PiRoamPrincipal,
	plugin,
} from "@earendil-works/pi-roam/v1";
import { output } from "../output-pins.ts";
import { Inbox, serveInbox } from "../output-registry.ts";
import { Player } from "../player.ts";
import { Output } from "./fixture.ts";

test("the inbox selects only the exact Audio route and exposes no callable registry value", async () => {
	const port = { driver: () => undefined };
	let resolve: ReturnType<typeof serveInbox> | undefined;
	const adapter = {
		name: "test-client",
		facet: defineFacet((h) => {
			resolve = serveInbox(h);
		}),
	};
	const candidate = (name: string, typed: boolean) => ({
		name,
		facet: defineFacet((h, self) => {
			if (typed) contribute(h, plugin("anulman.audio").id("routes"), (life) => life.contribute(Inbox, port));
			else self.contribute(Inbox, port);
		}),
	});
	for (const [name, typed] of [
		["other", true],
		[output.id, false],
		[output.id, true],
	] as const) {
		const host = createHost<PiRoamPrincipal>({ readyTimeout: 2000, onError: (e) => assert.fail(e.kind) });
		try {
			await host.load([adapter, candidate(name, typed)], ctx);
			const token = (await host.registry(Inbox, ctx)).value;
			if (name !== output.id || !typed) {
				assert.equal(token, undefined);
				continue;
			}
			assert.ok(token && resolve);
			assert.deepEqual(Object.keys(token), []);
			assert.equal(resolve(token), port);
			assert.equal(resolve({}), undefined);
		} finally {
			await host.close(ctx);
		}
	}
});

test("revoking a binding retires its receiver even after a new connection", () => {
	const p = new Player();
	const task = new AbortController();
	p.beginRestore("me", task.signal);
	const peer = new Output();
	let permission: AbortSignal | undefined;
	const end = p.bindPort("me", (signal) => {
		permission = signal;
		return peer;
	});
	assert.ok(end);
	p.configureShared("me", true);
	assert.equal((peer.commands.at(-1) as { shared: boolean }).shared, true);
	peer.live.abort();
	assert.equal(permission?.aborted, true);
	assert.equal(p.pairedWith("me"), undefined);
	const second = new Output();
	const close = p.bindPort("me", () => second);
	end();
	assert.equal(p.pairedWith("me"), second.signal);
	close?.();
	p.disconnect();
});
