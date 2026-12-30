import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Player } from "../../player.ts";
import { source } from "../../source.ts";
import { bind } from "../../test/fixture.ts";
import { openLibrary } from "./library.ts";

const server = "https://library.example.org/music/";
const credential = "synthetic-user";
const signal = () => new AbortController().signal;
const sample = () => new Response(Uint8Array.of(0, 1, 2), { headers: { "Content-Type": "audio/wav" } });
const subsonic = (song: unknown[]) => ({ "subsonic-response": { status: "ok", searchResult3: { song } } });
const plex = (MediaContainer: unknown) => ({ MediaContainer });
const section = plex({
	Directory: [
		{ key: "3", type: "movie" },
		{ key: "4", type: "artist" },
	],
});
const item = (key: string) => ({ type: "track", ratingKey: "42", title: "Silence", Media: [{ Part: [{ key }] }] });
const nav = subsonic([{ id: "private-track", title: "Test" }]);

function fixture(t: TestContext, ...responses: unknown[]) {
	const requests: Request[] = [];
	const prior = globalThis.fetch;
	t.after(() => {
		globalThis.fetch = prior;
	});
	globalThis.fetch = async (url, init) => {
		const request = new Request(url, init);
		requests.push(request);
		assert.ok(request.url.startsWith(server));
		assert.equal(request.credentials, "omit");
		assert.equal(request.cache, "no-store");
		assert.equal(request.referrerPolicy, "no-referrer");
		assert.equal(request.redirect, "error");
		assert.ok(responses.length);
		const reply = responses.shift();
		if (reply instanceof Error) throw reply;
		return reply instanceof Response ? reply : Response.json(reply);
	};
	return requests;
}

test("Navidrome uses private form POST, pages metadata first and stops reads after disconnect", async (t) => {
	const requests = fixture(
		t,
		subsonic(Array.from({ length: 250 }, (_, i) => ({ id: i, title: String(i) }))),
		nav,
		sample(),
	);
	const library = await openLibrary("navidrome", server, credential, signal());
	assert.equal(library.tracks.length, 251);
	assert.equal(requests.length, 2);
	assert.equal(requests[0].url, `${server}rest/search3.view`);
	assert.equal(requests[0].method, "POST");
	assert.equal((await requests[1].formData()).get("songOffset"), "250");
	const track = library.tracks[250];
	assert.equal(track.title, "Test");
	assert.equal((await track.load(signal())).size, 3);
	assert.equal(requests[2].url, `${server}rest/stream.view`);
	const params = await requests[2].formData();
	assert.equal(params.get("apiKey"), credential);
	assert.equal(params.get("id"), "private-track");
	assert.doesNotMatch(JSON.stringify(library), /synthetic-user|private-track|library.example/);
	library.dispose?.();
	await assert.rejects(track.load(signal()), { name: "AbortError" });
	assert.equal(requests.length, 3);
});

test("Jellyfin scopes each item query to the authenticated user and streams the chosen original", async (t) => {
	const row = { Name: "Silence", Artists: ["Test"], Type: "Audio" };
	const requests = fixture(
		t,
		{ Id: "me" },
		{ Items: [{ ...row, Id: "a" }], TotalRecordCount: 2 },
		{ Items: [{ ...row, Id: "b" }], TotalRecordCount: 2 },
		sample(),
	);
	const library = await openLibrary("jellyfin", server, credential, signal());
	assert.equal(requests[0].url, `${server}Users/Me`);
	assert.equal(new URL(requests[1].url).searchParams.get("userId"), "me");
	assert.equal(new URL(requests[2].url).searchParams.get("startIndex"), "1");
	assert.equal(library.tracks[1].detail, "Test");
	assert.equal((await library.tracks[1].load(signal())).type, "audio/wav");
	assert.equal(requests[3].url, `${server}Audio/b/stream?static=true`);
	for (const request of requests) assert.match(request.headers.get("authorization")!, /Token="synthetic-user"/);
});

test("Plex restricts metadata to music sections and uses only a validated local part", async (t) => {
	const path = "/library/parts/42/123/file.flac";
	const requests = fixture(t, section, plex({ Metadata: [item(path)] }), sample());
	const library = await openLibrary("plex", server, credential, signal());
	assert.equal(requests[0].url, `${server}library/sections`);
	assert.equal(new URL(requests[1].url).pathname, "/music/library/sections/4/all");
	assert.equal(new URL(requests[1].url).searchParams.get("type"), "10");
	await library.tracks[0].load(signal());
	assert.equal(requests[2].url, `${server}${path.slice(1)}`);
	for (const request of requests) assert.equal(request.headers.get("x-plex-token"), credential);
});

test("Untrusted addresses, part URLs, unexpected account data and error bodies stay out of requests and errors", async (t) => {
	const requests = fixture(
		t,
		section,
		plex({ Metadata: [item("https://elsewhere.invalid/file.wav")] }),
		{ Id: "me" },
		{ Items: [{ Name: "bad", Type: "Audio", Id: "../other" }] },
		new Response(credential, { status: 403 }),
		new Error(credential),
		{ "subsonic-response": { status: "failed", error: { message: credential } } },
	);
	for (const address of [
		"http://music.invalid",
		"https://a:b@music.invalid",
		`${server}?key=x`,
		`${server}#bad`,
		"not a URL",
	]) {
		await assert.rejects(openLibrary("jellyfin", address, credential, signal()), /HTTPS/);
	}
	assert.equal(requests.length, 0);
	await assert.rejects(openLibrary("plex", server, credential, signal()), /Unexpected/);
	await assert.rejects(openLibrary("jellyfin", server, credential, signal()), /Unexpected/);
	await assert.rejects(openLibrary("jellyfin", server, credential, signal()), /Access denied/);
	await assert.rejects(openLibrary("jellyfin", server, credential, signal()), /Server unavailable/);
	await assert.rejects(openLibrary("navidrome", server, credential, signal()), /Check your player/);
	assert.equal(requests.length, 7);
});

test("Cancellation and disconnect are isolated between simultaneous libraries", async (t) => {
	const requests = fixture(
		t,
		nav,
		nav,
		sample(),
		sample(),
		new Response("{}", { headers: { "Content-Type": "application/json" } }),
	);
	const first = await openLibrary("navidrome", server, "first", signal());
	const second = await openLibrary("navidrome", server, "second", signal());
	const pending = first.tracks[0].load(signal());
	first.dispose?.();
	await assert.rejects(pending, { name: "AbortError" });
	await assert.rejects(second.tracks[0].load(AbortSignal.abort()), { name: "AbortError" });
	await second.tracks[0].load(signal());
	assert.equal((await requests[3].formData()).get("apiKey"), "second");
	await assert.rejects(second.tracks[0].load(signal()), /Unexpected/);
});

test("A library exceeding the metadata budget stops without loading media", async (t) => {
	const requests = fixture(t, new Response(new Uint8Array(4 * 1024 * 1024 + 1)));
	await assert.rejects(openLibrary("navidrome", server, credential, signal()), /exceeds 4 MiB/);
	assert.equal(requests.length, 1);
});

test("Canceled setup, empty libraries and oversized media never reach the player", async (t) => {
	const requests = fixture(
		t,
		subsonic([]),
		nav,
		new Response(Uint8Array.of(0), {
			headers: { "content-type": "audio/wav", "content-length": String(64 * 1024 * 1024 + 1) },
		}),
	);
	await assert.rejects(openLibrary("navidrome", server, credential, AbortSignal.abort()), { name: "AbortError" });
	assert.equal(requests.length, 0);
	await assert.rejects(openLibrary("navidrome", server, credential, signal()), /No audio tracks/);
	const library = await openLibrary("navidrome", server, credential, signal());
	await assert.rejects(library.tracks[0].load(signal()), /exceeds 64 MiB/);
});

test("provider labels and numbering survive, never raw server paths, credentials or track IDs", async (t) => {
	const metadata = {
		...item("/library/parts/42/123/file.flac"),
		parentIndex: 2,
		index: 7,
		parentTitle: "A",
		grandparentTitle: "B",
		Media: [{ Part: [{ key: "/library/parts/42/123/file.flac", file: "/Hidden/one.flac" }] }],
	};
	fixture(
		t,
		subsonic([
			{
				id: "private-id",
				title: "Title",
				artist: "B",
				album: "A",
				discNumber: 2,
				track: 7,
				suffix: "flac",
				path: "Hidden/one.flac",
			},
		]),
		{ Id: "me" },
		{
			Items: [
				{
					Type: "Audio",
					Id: "secret-id",
					Name: "Title",
					Artists: ["B"],
					Album: "A",
					ParentIndexNumber: 2,
					IndexNumber: 7,
					Container: "FLAC",
				},
			],
			TotalRecordCount: 1,
		},
		section,
		plex({ Metadata: [metadata] }),
	);
	for (const kind of ["navidrome", "jellyfin", "plex"] as const) {
		const library = await openLibrary(kind, server, credential, signal());
		const { album, artist, disc, track, type, id } = library.tracks[0];
		assert.deepEqual(
			{ album, artist, disc, track, type },
			{ album: "A", artist: "B", disc: 2, track: 7, type: "flac" },
		);
		assert.match(id, /^[0-9a-f-]{36}$/);
		assert.doesNotMatch(JSON.stringify(library), /Hidden|secret-id|private-id|synthetic-user/);
	}
});

test("Plex prefers playable lossless versions within one track and preserves ties, IDs and order", async (t) => {
	const part = (n: number, container: string, audioCodec: string, size: number | string = 512) => ({
		container,
		audioCodec,
		Part: [{ key: `/library/parts/${n}/file.${container}`, size }],
	});
	const aac = part(1, "m4a", "aac");
	const alac = part(2, "m4a", "alac");
	const flac = part(3, "flac", "flac");
	const oversized = part(4, "flac", "flac", 65 * 1024 * 1024);
	const mp3 = part(5, "mp3", "mp3");
	const Metadata = [
		[aac, alac, flac],
		[alac, oversized, aac, mp3],
		[aac, flac, part(6, "flac", "flac")],
		[alac, mp3, aac],
		[part(7, "flac", "flac", "83886080"), mp3],
	].map((Media, n) => ({ type: "track", ratingKey: n, title: "Same title", Media }));
	const requests = fixture(t, section, plex({ Metadata }), sample(), sample(), sample(), sample(), sample());
	const library = await openLibrary(
		"plex",
		server,
		credential,
		signal(),
		(mime, route) => route === "blob" && mime !== 'audio/mp4; codecs="alac"',
	);
	assert.equal(requests.length, 2);
	assert.equal(new Set(library.tracks.map((t) => t.id)).size, 5);
	for (const track of library.tracks) await track.load(signal());
	assert.deepEqual(
		requests.slice(2).map((req) => req.url),
		["3/file.flac", "1/file.m4a", "3/file.flac", "5/file.mp3", "5/file.mp3"].map(
			(path) => `${server}library/parts/${path}`,
		),
	);
});

test("oversized Plex version stays listed but cannot start or fetch even by explicit request", async (t) => {
	const path = "/library/parts/8/file.flac";
	const metadata = { ...item(path), Media: [{ Part: [{ key: path, size: "83886080" }] }] };
	const requests = fixture(t, section, plex({ Metadata: [metadata] }));
	const library = await openLibrary("plex", server, credential, signal(), (_, route) => route === "blob");
	const player = new Player();
	const out = bind(player);
	player.connect("owner", library, 0);
	const track = library.tracks[0];
	assert.equal(player.playable(track), false);
	player.execute({ cmd: "replace", ids: [track.id] });
	player.play();
	assert.equal(player.queue.current, -1);
	assert.equal(player.queue.entries.length, 1);
	assert.match(player.error ?? "", /64 MiB/);
	assert.equal(out.items, undefined);
	assert.equal(requests.length, 2);
	player.disconnect();
});

const page = 256 * 1024;
const large = 80 * 1024 * 1024;
const head = (at = 0, n = page, tag = '"rev1"', total = large) =>
	new Response(new Uint8Array(n).fill(7), {
		status: 206,
		headers: { "Content-Type": "audio/flac", "Content-Range": `bytes ${at}-${at + n - 1}/${total}`, ETag: tag },
	});
const trackRow = (size = large) => subsonic([{ id: "opaque", title: "test", suffix: "flac", size }]);
const prepare = async (track: Parameters<typeof source>[0]) => {
	const pick = source(track);
	const length = await pick.item.resolve!(signal(), undefined, () => true);
	return { ...pick, length };
};

test("large FLAC streams across all three authenticated adapters, once per exact byte range", async (t) => {
	const path = "/library/parts/42/123/file.flac";
	const requests = fixture(
		t,
		trackRow(),
		head(),
		head(large - 100, 100),
		{ Id: "me" },
		{ Items: [{ Id: "k", Type: "Audio", Container: "flac", Name: "test" }], TotalRecordCount: 1 },
		head(),
		head(large - 100, 100),
		section,
		plex({
			Metadata: [
				{
					...item(path),
					Media: [
						{ Part: [{ key: "/library/parts/9/file.mp3" }] },
						{ Part: [{ key: path, size: String(large) }] },
					],
				},
			],
		}),
		head(),
		head(large - 100, 100),
	);
	for (const kind of ["navidrome", "jellyfin", "plex"] as const) {
		const lib = await openLibrary(kind, server, credential, signal(), () => true);
		assert.equal(lib.ranges, true);
		assert.equal(lib.tracks[0].type, "flac");
		const before = requests.length;
		const pick = await prepare(lib.tracks[0]);
		assert.equal(pick.length, large);
		assert.equal(requests.length, before + 1);
		assert.equal(pick.item.blob, undefined);
		assert.equal((await pick.item.read(0, page, signal()))[0], 7);
		assert.equal(requests.length, before + 1);
		await pick.item.read(large - 100, 100, signal());
		assert.equal(requests.length, before + 2);
		assert.deepEqual(
			requests.slice(-2).map((r) => r.headers.get("Range")),
			["bytes=0-262143", `bytes=${large - 100}-${large - 1}`],
		);
		for (const r of requests.slice(-2)) {
			if (kind === "navidrome") {
				assert.equal(r.method, "POST");
				assert.equal((await r.formData()).get("apiKey"), credential);
			}
			if (kind === "jellyfin") assert.match(r.headers.get("authorization")!, /Token="synthetic-user"/);
			if (kind === "plex") {
				assert.equal(r.headers.get("x-plex-token"), credential);
				assert.ok(r.url.endsWith(path));
			}
			assert.ok(!r.url.includes(credential));
		}
		assert.doesNotMatch(JSON.stringify(pick.item), /synthetic-user|rev1|library.example|opaque/);
		pick.close();
		await assert.rejects(pick.item.read(0, 42, signal()), { name: "AbortError" });
		lib.dispose();
	}
});

test("large files cannot consume a full fallback after ignored Range, hidden totals, weak or missing tag", async (t) => {
	const responses = [
		sample(),
		head(),
		head(0, page, 'W/"rev1"'),
		head(),
		head(),
		new Response(credential, { status: 403 }),
	];
	responses[1].headers.delete("content-range");
	responses[3].headers.delete("etag");
	responses[4].headers.set("content-length", "1");
	const requests = fixture(t, trackRow(), ...responses);
	const lib = await openLibrary("navidrome", server, credential, signal(), () => true);
	for (const res of responses) {
		await assert.rejects(prepare(lib.tracks[0]), (e) => !String(e).includes(credential));
		assert.ok(res.bodyUsed);
	}
	assert.equal(requests.length, 1 + responses.length);
	assert(requests.slice(1).every((r) => r.headers.has("range")));
});

test("changed revision, changed total, malformed slice, truncated body and later 200 all stop without downgrade", async (t) => {
	const short = head(page, page - 1);
	short.headers.set("Content-Range", `bytes ${page}-${2 * page - 1}/${large}`);
	const replies = [
		head(page, page, '"rev2"'),
		head(page, page, '"rev1"', large + 1),
		head(page - 1),
		short,
		sample(),
		new Response(credential, { status: 401 }),
	];
	const requests = fixture(t, trackRow(), ...replies.flatMap((bad) => [head(), bad]));
	const lib = await openLibrary("navidrome", server, credential, signal(), () => true);
	for (const _ of replies) {
		const { item } = await prepare(lib.tracks[0]);
		await assert.rejects(item.read(page, page, signal()));
	}
	assert.equal(requests.length, 1 + 2 * replies.length);
});

test("small whole fallback for ignored Range, unsupported profiles and hidden validators; no partial splice", async (t) => {
	const partial = head(0, page, '"rev1"', 2 * page);
	const missing = head(0, page, 'W/"rev1"', 2 * page);
	const requests = fixture(t, trackRow(2 * page), sample(), partial, sample(), missing, sample());
	const lib = await openLibrary("navidrome", server, credential, signal(), () => true);
	for (let i = 0; i < 3; i++) {
		const { item } = source(lib.tracks[0]);
		const content = await item.resolve!(signal(), undefined, () => false);
		assert.ok(content instanceof Blob);
		assert.equal(content.size, 3);
	}
	assert.deepEqual(
		requests.slice(1).map((r) => r.headers.has("range")),
		[true, true, false, true, false],
	);
});

test("Plex skips a known oversized 96 kHz stream, but unrelated tracks never block streaming", async (t) => {
	const m4a = { Part: [{ key: "/library/parts/1/file.mp3" }] };
	const flac = { Part: [{ key: "/library/parts/2/file.flac", size: large }] };
	const requests = fixture(
		t,
		section,
		plex({
			Metadata: [
				{ ...item(""), Media: [flac] },
				{ ...item(""), ratingKey: "10", Media: [{ ...flac, audioSamplingRate: 96000 }, m4a] },
			],
		}),
		head(),
	);
	const lib = await openLibrary("plex", server, credential, signal(), () => true);
	assert.equal(lib.ranges, false);
	assert.equal(lib.tracks[1].type, "mp3");
	assert.equal((await prepare(lib.tracks[0])).length, large);
	assert.equal(requests.length, 3);
});

test("source or caller cancellation retires a pending lazy request", async (t) => {
	for (const cause of ["caller", "disconnect", "close"]) {
		fixture(t, trackRow());
		const lib = await openLibrary("navidrome", server, credential, signal(), () => true);
		const aborted = new AbortController();
		const pick = source(lib.tracks[0]);
		const gate = Promise.withResolvers<Response>();
		let active: AbortSignal | undefined;
		globalThis.fetch = async (_, options) => {
			active = options?.signal ?? undefined;
			return gate.promise;
		};
		const pending = pick.item.resolve!(aborted.signal, undefined, () => true);
		if (cause === "caller") aborted.abort();
		else if (cause === "disconnect") lib.dispose();
		else pick.close();
		assert.ok(active?.aborted);
		gate.resolve(head());
		await assert.rejects(pending, { name: "AbortError" });
	}
});

test("a hidden validator can fall back to a fresh complete file on a prepared stream output", async (t) => {
	const partial = head(0, page, 'W/"rev1"', 2 * page);
	const requests = fixture(t, trackRow(2 * page), partial, sample());
	const lib = await openLibrary("navidrome", server, credential, signal(), () => true);
	const { item } = source(lib.tracks[0]);
	assert.equal(await item.resolve!(signal(), "range", () => true), 3);
	assert.equal((await item.read(0, 3, signal())).length, 3);
	assert.deepEqual(
		requests.slice(1).map((r) => r.headers.has("range")),
		[true, false],
	);
});
