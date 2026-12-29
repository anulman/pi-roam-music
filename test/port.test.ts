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

test("the inbox selects only the exact Audio route and exposes no callable registry value", async () => {
	const port = { client: () => undefined };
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
	const peer = new AbortController();
	let old: typeof p.receiver | undefined;
	const end = p.bindPort("me", (receiver) => {
		old = receiver;
		return peer.signal;
	});
	assert.ok(old && end);
	assert.equal(old.prepare(), false);
	p.configureShared("me", true);
	assert.ok(old.prepare());
	peer.abort();
	assert.equal(p.sharedEnabled, false);
	assert.equal(p.pairedWith("me"), undefined);
	const close = p.bindPort("me", () => new AbortController().signal);
	p.configureShared("me", true);
	end();
	assert.equal(old.prepare(), false);
	assert.ok(p.pairedWith("me"));
	close?.();
	p.disconnect();
});
