import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { bindDiagnosticSink } from "../../diagnostics.ts";
import { Player } from "../../player.ts";
import { bind } from "../../test/fixture.ts";
import { restoreDropbox } from "./dropbox.ts";

const ok = () => new Response(new Uint8Array([7, 8, 9]), { status: 206, headers: { "Content-Range": "bytes 3-5/6" } });
async function playing(t: TestContext, download: (n: number, signal: AbortSignal) => Response | Promise<Response>) {
	const commands: string[] = [];
	const disconnected = new AbortController();
	const player = new Player();
	const output = bind(player);
	const prior = globalThis.fetch;
	t.after(() => {
		player.disconnect();
		globalThis.fetch = prior;
	});
	globalThis.fetch = async (url, init) => {
		if (String(url).endsWith("/token")) return Response.json({ access_token: "fake" });
		if (String(url).endsWith("/list_folder"))
			return Response.json({
				entries: [{ ".tag": "file", name: "mute.flac", size: 6, rev: "123456789" }],
				has_more: false,
			});
		const headers = new Headers(init?.headers);
		assert.equal(headers.get("Dropbox-API-Arg"), '{"path":"rev:123456789"}');
		assert.equal(headers.get("Range"), "bytes=3-5");
		commands.push(String(init?.method));
		return download(commands.length, init!.signal!);
	};
	const library = await restoreDropbox({ appKey: "fake", refresh: "fake" }, disconnected.signal);
	player.connect("owner", library, 0);
	player.control({ cmd: "replace", ids: [library.tracks[0].id, library.tracks[0].id] });
	player.control({ cmd: "play" });
	const item = output.items!.current;
	return { commands, output, player, item, disconnected };
}

const open = () => new AbortController().signal;
test("active Dropbox playback discards interrupted bodies and rereads the same revision without a new Play", async (t) => {
	const { commands, output, item } = await playing(t, (n) => {
		if (n === 1) throw new TypeError("offline");
		if (n === 2)
			return new Response(
				new ReadableStream({
					start(c) {
						c.enqueue(new Uint8Array([1]));
					},
					pull(c) {
						c.error(new TypeError("closed"));
					},
				}),
				{ status: 206, headers: { "Content-Range": "bytes 3-5/6" } },
			);
		return ok();
	});
	assert.deepEqual(await item.read(3, 3, open(), "prefetch"), new Uint8Array([7, 8, 9]));
	assert.deepEqual(commands, ["GET", "GET", "GET"]);
	assert.equal(output.commands.filter((c) => c.type === "play").length, 1);
});

test("bounded retries exclude rate limits, backpressure, malformed responses and nonplaying reads", async (t) => {
	let result = () => new Response(null, { status: 503 });
	const { commands, item, output } = await playing(t, () => result());
	await assert.rejects(item.read(3, 3, open(), "current"));
	assert.equal(commands.length, 3);
	for (const status of [400, 401, 403, 409, 416, 429, 501, 503]) {
		result = () => new Response(null, { status, headers: status === 503 ? { "Retry-After": "10" } : {} });
		const before: number = commands.length;
		await assert.rejects(item.read(3, 3, open(), "prefetch"));
		assert.equal(commands.length - before, status === 401 ? 2 : 1);
	}
	result = () => new Response("oops", { status: 206 });
	const before: number = commands.length;
	await assert.rejects(item.read(3, 3, open(), "current"));
	result = () => new Response(null, { status: 502 });
	await assert.rejects(item.read(3, 3, open(), "warm"));
	await assert.rejects(item.read(3, 3, open()));
	await assert.rejects(output.items!.next!.read(3, 3, open(), "prefetch"));
	output.report("paused");
	await assert.rejects(item.read(3, 3, open(), "current"));
	assert.equal(commands.length - before, 5);
});

test("source loss, pause, seek, revocation and selection changes win during backoff", async (t) => {
	for (const action of ["disconnect", "pause", "seek", "revoked", "next", "close"]) {
		const { commands, output, player, item, disconnected } = await playing(
			t,
			() => new Response(null, { status: 503 }),
		);
		const read = new AbortController();
		const done = assert.rejects(item.read(3, 3, read.signal, "prefetch"));
		await new Promise((resolve) => setImmediate(resolve));
		switch (action) {
			case "disconnect":
				disconnected.abort();
				break;
			case "pause":
				player.control({ cmd: "pause" });
				break;
			case "seek":
				read.abort();
				break;
			case "revoked":
				player.transport(false);
				player.transport(true);
				break;
			case "next":
				output.dispatch({ type: "next" });
				break;
			case "close":
				player.disconnect();
				break;
		}
		await done;
		assert.deepEqual(commands, ["GET"], action);
	}
});

function clock(t: TestContext) {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	return async (ms = 0) => {
		t.mock.timers.tick(ms);
		await new Promise((resolve) => setImmediate(resolve));
	};
}
const body = (stream: ReadableStream<Uint8Array>) =>
	new Response(stream, { status: 206, headers: { "Content-Range": "bytes 3-5/6" } });
for (const stage of ["headers", "body"])
	test(`idle ${stage} on the old interface retries just the promoted occurrence`, async (t) => {
		const step = clock(t);
		const old = Promise.withResolvers<Response>();
		let oldSignal: AbortSignal | undefined;
		let canceled = 0;
		const events: string[] = [];
		const session = new AbortController();
		t.after(() => session.abort());
		assert(bindDiagnosticSink((e) => events.push(e), session.signal));
		let network = "wifi";
		const routes: string[] = [];
		const { commands, item, output } = await playing(t, (n, signal) => {
			routes.push(network);
			if (n !== 2) return ok();
			oldSignal = signal;
			if (stage === "headers") return old.promise;
			return body(
				new ReadableStream({
					start(c) {
						c.enqueue(new Uint8Array([1]));
					},
					cancel() {
						canceled++;
					},
				}),
			);
		});
		const promoted = output.items!.next!;
		assert.notEqual(promoted.id, item.id);
		await promoted.read(3, 3, open(), "warm");
		output.dispatch({ type: "next" });
		assert.equal(output.items?.current.id, promoted.id);
		const result = promoted.read(3, 3, open(), "prefetch");
		await step();
		network = "cellular";
		await step(3999);
		assert.equal(oldSignal?.aborted, false);
		await step(1);
		assert.equal(oldSignal?.aborted, true);
		await step(199);
		assert.equal(commands.length, 2);
		await step(1);
		assert.deepEqual(await result, new Uint8Array([7, 8, 9]));
		assert.deepEqual(routes, ["wifi", "wifi", "cellular"]);
		if (stage === "headers") {
			old.resolve(
				body(
					new ReadableStream({
						cancel() {
							canceled++;
						},
					}),
				),
			);
			await step(135000);
		}
		assert.equal(canceled, 1);
		assert.equal(commands.length, 3);
		assert.equal(output.commands.filter((c) => c.type === "play").length, 1);
		assert.equal(output.items?.current.id, promoted.id);
		assert(events.includes(`music.range.idle-${stage}`));
		assert(events.includes("music.range.retry"));
	});

test("an extended outage still has a final authorized retry after the replacement path fails at 135s", async (t) => {
	const step = clock(t);
	const replacement = Promise.withResolvers<Response>();
	const { commands, item, output } = await playing(t, (n) =>
		n === 1 ? new Promise(() => {}) : n === 2 ? replacement.promise : ok(),
	);
	const result = item.read(3, 3, open(), "current");
	await step();
	await step(4000);
	await step(200);
	assert.equal(commands.length, 2);
	await step(130782);
	assert.equal(commands.length, 2);
	replacement.reject(new TypeError("interface down"));
	await step();
	await step(800);
	assert.deepEqual(await result, new Uint8Array([7, 8, 9]));
	assert.equal(commands.length, 3);
	assert.equal(output.commands.filter((c) => c.type === "play").length, 1);
});

test("slow real byte progress refreshes the idle deadline without replaying the page", async (t) => {
	const step = clock(t);
	let sink!: ReadableStreamDefaultController<Uint8Array>;
	let signal!: AbortSignal;
	const { commands, item } = await playing(t, (_, s) => {
		signal = s;
		return body(
			new ReadableStream({
				start(c) {
					sink = c;
				},
			}),
		);
	});
	const result = item.read(3, 3, open(), "current");
	await step();
	for (const b of [7, 8, 9]) {
		await step(3900);
		sink.enqueue(Uint8Array.of(b));
		await step();
	}
	sink.close();
	assert.deepEqual(await result, new Uint8Array([7, 8, 9]));
	await step(200000);
	assert(!signal.aborted);
	assert.equal(commands.length, 1);
});

test("silent downloads exhaust exactly three attempts and leave no late work", async (t) => {
	const step = clock(t);
	const signals: AbortSignal[] = [];
	const { commands, item, output } = await playing(t, (_, s) => {
		signals.push(s);
		return new Promise(() => {});
	});
	const failed = assert.rejects(item.read(3, 3, open(), "prefetch"), /reach Dropbox/);
	await step();
	for (const ms of [4000, 200, 150000, 800, 4000]) await step(ms);
	assert.equal(commands.length, 3);
	await failed;
	assert(signals.every((s) => s.aborted));
	await step(200000);
	assert.equal(commands.length, 3);
	assert.equal(output.commands.filter((c) => c.type === "play").length, 1);
});

test("stop, lost ownership, revocation and canceled seeks beat an idle request even if fetch ignores abort", async (t) => {
	const step = clock(t);
	for (const action of ["stop", "owner", "revoke", "seek", "selection"]) {
		const read = new AbortController();
		let request!: AbortSignal;
		const { item, commands, output, player } = await playing(t, (_, signal) => {
			request = signal;
			return new Promise(() => {});
		});
		const failed = assert.rejects(item.read(3, 3, read.signal, "prefetch"));
		await step();
		assert(!request.aborted);
		switch (action) {
			case "stop":
				output.dispatch({ type: "stop" });
				break;
			case "owner":
				player.disconnect();
				break;
			case "revoke":
				player.transport(false);
				break;
			case "seek":
				read.abort();
				break;
			case "selection":
				output.dispatch({ type: "next" });
				break;
		}
		await step(4000);
		await step(200000);
		await failed;
		assert(request.aborted);
		assert.deepEqual(commands, ["GET"], action);
	}
});

test("warm and adjacent reads have no inactivity deadline or recovery budget", async (t) => {
	const step = clock(t);
	let pending = Promise.withResolvers<Response>();
	let signal!: AbortSignal;
	const { commands, output } = await playing(t, (_, s) => {
		signal = s;
		return pending.promise;
	});
	for (const purpose of ["warm", "prefetch"] as const) {
		const req = output.items!.next!.read(3, 3, open(), purpose);
		await step(5000);
		assert(!signal.aborted);
		pending.resolve(ok());
		await req;
		pending = Promise.withResolvers<Response>();
	}
	assert.equal(commands.length, 2);
});

test("the replacement request may resume slowly while still authorized", async (t) => {
	const step = clock(t);
	const recovery = Promise.withResolvers<Response>();
	const { item, commands } = await playing(t, (n) => (n === 1 ? new Promise(() => {}) : recovery.promise));
	const result = item.read(3, 3, open(), "prefetch");
	await step();
	await step(4000);
	await step(200);
	await step(130800);
	recovery.resolve(ok());
	assert.deepEqual(await result, new Uint8Array([7, 8, 9]));
	assert.deepEqual(commands, ["GET", "GET"]);
});
