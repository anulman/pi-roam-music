import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Player } from "../../player.ts";
import { bind } from "../../test/fixture.ts";
import { restoreDropbox } from "./dropbox.ts";

const ok = () => new Response(new Uint8Array([7, 8, 9]), { status: 206, headers: { "Content-Range": "bytes 3-5/6" } });
async function playing(t: TestContext, download: (n: number) => Response) {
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
		return download(commands.length);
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
