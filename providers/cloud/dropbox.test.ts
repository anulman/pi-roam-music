import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { bindDiagnosticSink } from "../../diagnostics.ts";
import { source } from "../../source.ts";
import { beginDropbox } from "./dropbox.ts";

const key = "testapp";
const file = { ".tag": "file", rev: "a000000001", name: "Silence.wav", size: 3 };
const scope = "files.metadata.read files.content.read";
const grant = { access_token: "synthetic", scope };
const page = { entries: [file], has_more: false };
const open = () => new AbortController().signal;

function fixture(t: { after: (f: () => void) => void }, ...responses: unknown[]) {
	const requests: { url: URL; body: string; headers: Headers }[] = [];
	const prior = globalThis.fetch;
	t.after(() => {
		globalThis.fetch = prior;
	});
	globalThis.fetch = async (input, init) => {
		assert.equal(init?.redirect, "error");
		assert.equal(init?.cache, "no-store");
		assert.equal(init?.method, String(input).endsWith("/download") ? "GET" : "POST");
		assert.equal(init?.credentials, "omit");
		assert.equal(init?.referrerPolicy, "no-referrer");
		requests.push({ url: new URL(String(input)), body: String(init?.body), headers: new Headers(init?.headers) });
		assert.ok(responses.length, "Unexpected Dropbox request");
		const reply = responses.shift();
		return reply instanceof Response ? reply : Response.json(reply);
	};
	return requests;
}

test("read-only S256 approval, app-folder root, pagination and lazy playback; no credential serialization", async (t) => {
	const requests = fixture(
		t,
		grant,
		{
			entries: [file, { ...file, name: "Tall.m4a", rev: "123abc123", size: 65 * 1024 * 1024 }],
			has_more: true,
			cursor: "next",
		},
		{
			entries: [
				{ ...file, name: "ignored.txt" },
				{ ...file, name: "No new titles.m4b", rev: "b000000012" },
				{ ...file, name: "Applause.mp3", rev: "123456789" },
			],
			has_more: false,
		},
		new Response(new Uint8Array([1, 2, 3]), { status: 206, headers: { "Content-Range": "bytes 0-2/3" } }),
	);
	const start = await beginDropbox(key);
	const { origin, searchParams } = new URL(start.url);
	assert.equal(origin, "https://www.dropbox.com");
	assert.equal(searchParams.get("code_challenge_method"), "S256");
	assert.equal(searchParams.get("scope"), scope);
	assert.equal(searchParams.get("token_access_type"), "online");
	assert.equal(searchParams.has("redirect_uri"), false);
	assert.equal(requests.length, 0);
	const library = await start.complete("test code", open());
	assert.deepEqual(
		requests.map((r) => r.url.pathname),
		["/oauth2/token", "/2/files/list_folder", "/2/files/list_folder/continue"],
	);
	const post = new URLSearchParams(requests[0].body);
	assert.equal(post.get("code"), "test code");
	assert.equal(
		searchParams.get("code_challenge"),
		createHash("sha256").update(post.get("code_verifier")!).digest("base64url"),
	);
	assert.equal(JSON.parse(requests[1].body).path, "");
	assert.deepEqual(JSON.parse(requests[2].body), { cursor: "next" });
	assert.deepEqual(
		library.tracks.map((t) => t.title),
		["Applause", "Silence", "Tall"],
	);
	assert.doesNotMatch(JSON.stringify(library), /synthetic|test code|Test &|a000000001/);
	assert.equal((await library.tracks[1].file!.read(0, 3, open())).length, 3);
	assert.equal(requests[3].url.href, "https://content.dropboxapi.com/2/files/download");
	assert.equal(requests[3].headers.get("Authorization"), "Bearer synthetic");
	assert.equal(requests[3].headers.get("Dropbox-API-Arg"), JSON.stringify({ path: `rev:${file.rev}` }));
	library.dispose?.();
	await assert.rejects(library.tracks[1].file!.read(0, 3, open()), { name: "AbortError" });
	assert.equal(requests.length, 4);
});

test("rejects invalid keys, extra scopes, repeated cursors and errors with private details", async (t) => {
	const loop = { entries: [], cursor: "cursor", has_more: true };
	const requests = fixture(
		t,
		{ ...grant, scope: `${scope} files.content.write` },
		grant,
		loop,
		loop,
		new Response("synthetic-private-detail", { status: 409 }),
	);
	await assert.rejects(beginDropbox(""), /app key/);
	const run = async () => (await beginDropbox(key)).complete("test", open());
	await assert.rejects(run(), /permissions/);
	assert.equal(requests.length, 1);
	await assert.rejects(run(), /Unexpected response/);
	await assert.rejects(run(), (e: Error) => !e.message.includes("private-detail") && e.message.includes("folder"));
});

test("aborted requests fail closed without an account fallback; truncated downloads are rejected", async (t) => {
	const requests = fixture(t, grant, page, new Response("x"));
	const start = await beginDropbox(key);
	await assert.rejects(start.complete("test", AbortSignal.abort()), { name: "AbortError" });
	const library = await start.complete("test", open());
	await assert.rejects(library.tracks[0].file!.read(0, 3, AbortSignal.abort()), { name: "AbortError" });
	assert.equal(requests.length, 2);
	await assert.rejects(library.tracks[0].file!.read(0, 3, open()), /Unexpected response/);
});

test("empty app folder connects, refresh reads root again and never creates a folder", async (t) => {
	const requests = fixture(t, grant, { entries: [], has_more: false }, page);
	const lib = await (await beginDropbox(key)).complete("synthetic", open());
	assert.equal(lib.tracks.length, 0);
	assert.equal(lib.ranges, true);
	assert.deepEqual(
		(await lib.refresh?.())?.map((t) => t.title),
		["Silence"],
	);
	assert.deepEqual(
		requests.slice(1).map((r) => [r.url.pathname, JSON.parse(r.body).path]),
		[
			["/2/files/list_folder", ""],
			["/2/files/list_folder", ""],
		],
	);
	lib.dispose?.();
	await assert.rejects(lib.refresh!(), { name: "AbortError" });
});

test("Dropbox refresh keeps the same revision handle, exposes the immediate folder only and rotates on reconnect", async (t) => {
	const result = { entries: [{ ...file, path_display: "/Private/Clips/Silence.wav" }], has_more: false };
	fixture(t, grant, result, result, grant, result);
	const start = await beginDropbox(key);
	const first = await start.complete("test", open());
	assert.equal(first.tracks[0].directory, "Clips");
	assert.equal(first.tracks[0].type, "wav");
	assert.equal(first.tracks[0].id, (await first.refresh!())[0].id);
	assert.doesNotMatch(JSON.stringify(first), /Private|a000000001/);
	first.dispose?.();
	const second = await (await beginDropbox(key)).complete("new", open());
	assert.notEqual(first.tracks[0].id, second.tracks[0].id);
});

test("opt-in offline grant is saved before listing, temporary list failure needs no new code", async (t) => {
	const { restoreDropbox } = await import("./dropbox.ts");
	const requests = fixture(
		t,
		{ ...grant, refresh_token: "synthetic-persist" },
		new Response(null, { status: 429 }),
		{ access_token: "synthetic-renewed", expires_in: 1200 },
		page,
	);
	const saved: { appKey: string; refresh: string }[] = [];
	const start = await beginDropbox(key, async (value) => {
		saved.push(value);
	});
	assert.equal(new URL(start.url).searchParams.get("token_access_type"), "offline");
	await assert.rejects(start.complete("synthetic", open()), /busy/);
	assert.deepEqual(saved, [{ appKey: key, refresh: "synthetic-persist" }]);
	const lib = await restoreDropbox(saved[0], open());
	assert.deepEqual(Array.from(new URLSearchParams(requests[2].body).keys()).sort(), [
		"client_id",
		"grant_type",
		"refresh_token",
	]);
	assert.equal(requests[3].headers.get("Authorization"), "Bearer synthetic-renewed");
	assert.equal(lib.tracks.length, 1);
	assert.doesNotMatch(JSON.stringify(lib), /synthetic/);
	lib.dispose?.();
});

test("offline refuses missing refresh, storage failure, broader grant and expired renewal", async (t) => {
	const { restoreDropbox, Expired } = await import("./dropbox.ts");
	const requests = fixture(
		t,
		grant,
		{ ...grant, refresh_token: "fake" },
		{ ...grant, scope: `${scope} files.content.write` },
		Response.json({ error: "invalid_grant" }, { status: 400 }),
	);
	const start = await beginDropbox(key, async () => {
		throw Error("private");
	});
	await assert.rejects(start.complete("synthetic", open()), /offline/);
	await assert.rejects(start.complete("synthetic", open()), /Could not save/);
	const restore = () => restoreDropbox({ appKey: key, refresh: "synthetic" }, open());
	await assert.rejects(restore(), /permissions/);
	await assert.rejects(restore(), Expired);
	assert.equal(requests.length, 4);
});

test("rev-bound FLAC ranges require exact partial responses; ignored and oversized bodies are canceled", async (t) => {
	const prior = globalThis.fetch;
	t.after(() => {
		globalThis.fetch = prior;
	});
	const size = 96 * 1024 * 1024;
	const headers = { "Content-Range": `bytes 3-6/${size}` };
	let canceled = 0;
	const reply = (status: number, fields: Record<string, string>, bytes: number) =>
		new Response(
			new ReadableStream({
				start(c) {
					c.enqueue(new Uint8Array(bytes));
				},
				cancel() {
					canceled++;
				},
			}),
			{ status, headers: fields },
		);
	const results = [
		reply(200, {}, 4),
		reply(206, { "Content-Range": `bytes 3-6/999` }, 4),
		reply(206, headers, 5),
		new Response(new Uint8Array(3), { status: 206, headers }),
		new Response(new Uint8Array(4), { status: 206, headers }),
	];
	globalThis.fetch = async (url, init) => {
		if (String(url).endsWith("/oauth2/token")) return Response.json(grant);
		if (String(url).endsWith("/list_folder"))
			return Response.json({ entries: [{ ...file, name: "Silence.flac", size }], has_more: false });
		assert.equal(String(url), "https://content.dropboxapi.com/2/files/download");
		const h = new Headers(init?.headers);
		assert.equal(init?.method, "GET");
		assert.equal(init?.redirect, "error");
		assert.equal(init?.credentials, "omit");
		assert.equal(h.get("Range"), "bytes=3-6");
		assert.equal(h.get("Authorization"), "Bearer synthetic");
		assert.equal(h.get("Dropbox-API-Arg"), JSON.stringify({ path: "rev:a000000001" }));
		return results.shift()!;
	};
	const lib = await (await beginDropbox(key)).complete("test", open());
	const fileSource = lib.tracks[0].file!;
	await assert.rejects(fileSource.read(0, 262145, open()));
	for (let i = 0; i < 4; i++) await assert.rejects(fileSource.read(3, 4, open()));
	assert.equal(canceled, 3);
	assert.equal((await fileSource.read(3, 4, open())).length, 4);
	lib.dispose?.();
	await assert.rejects(fileSource.read(3, 4, open()), { name: "AbortError" });
});

test("playback diagnostics distinguish validated range data from invalid bodies and metadata reads", async (t) => {
	const responses = [3, 3, 3, 3, 2].map(
		(n) => new Response(new Uint8Array(n), { status: 206, headers: { "Content-Range": "bytes 0-2/3" } }),
	);
	const requests = fixture(t, grant, page, ...responses);
	const session = new AbortController();
	t.after(() => session.abort());
	const events: string[] = [];
	assert(bindDiagnosticSink((code) => events.push(code), session.signal));
	const library = await (await beginDropbox(key)).complete("test code", open());
	const track = library.tracks[0];
	await track.file!.read(0, 3, open());
	assert.deepEqual(events, []);
	const playback = source(track);
	for (const purpose of ["current", "warm", "prefetch"] as const) {
		await playback.item.read(0, 3, open(), purpose);
		assert.deepEqual(
			events.slice(-4),
			["request", "response", "body", "validated"].map((stage) => `music.range.${purpose}-${stage}`),
		);
	}
	await assert.rejects(playback.item.read(0, 3, open(), "prefetch"), /Unexpected response/);
	assert.equal(events.at(-1), "music.range.prefetch-failed");
	assert.equal(events.length, 13);
	assert.equal(requests.length, 7);
	for (const req of requests.slice(2)) {
		assert.equal(req.headers.get("Range"), "bytes=0-2");
		assert.equal(req.headers.get("Dropbox-API-Arg"), JSON.stringify({ path: `rev:${file.rev}` }));
	}
	playback.close();
	library.dispose?.();
});

test("only a live playback lease can retain a private Dropbox revision", async (t) => {
	fixture(t, grant, page, new Response(null, { status: 403 }));
	const library = await (await beginDropbox(key)).complete("test", open());
	const track = library.tracks[0];
	assert.equal(source(track).item.windowLease, undefined);
	let active = "";
	const permission = new AbortController();
	const access = { signal: () => permission.signal, playing: (id: string) => active === id };
	const current = source(track, access),
		next = source(track, access);
	const a = current.item.windowLease!(),
		b = next.item.windowLease!();
	active = current.item.id;
	assert(a.active() && !b.active());
	next.close();
	assert(b.signal.aborted && !a.signal.aborted);
	await assert.rejects(current.item.read(0, 3, open(), "prefetch"));
	assert(a.signal.aborted);
});
for (const cause of ["disconnect", "dispose"])
	test(`private window closes on ${cause}`, async (t) => {
		fixture(t, grant, page);
		const library = await (await beginDropbox(key)).complete("test", open());
		const permission = new AbortController();
		const { item } = source(library.tracks[0], { signal: () => permission.signal, playing: () => true });
		const lease = item.windowLease!();
		assert(!lease.signal.aborted);
		if (cause === "disconnect") permission.abort();
		else library.dispose?.();
		assert(lease.signal.aborted);
		await assert.rejects(item.read(0, 3, open()));
	});
