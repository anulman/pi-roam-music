import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Player } from "../../player.ts";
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
	const library = await openLibrary("plex", server, credential, signal(), () => true);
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
