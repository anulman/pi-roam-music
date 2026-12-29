import assert from "node:assert/strict";
import test from "node:test";
import { discover, filterTracks } from "../discovery.ts";
import { local } from "../local.ts";
import type { ServerTrack, Track } from "../provider.ts";
import { readTags } from "../tags.ts";

const u32 = (n: number) => {
	const b = Buffer.alloc(4);
	b.writeUInt32LE(n);
	return b;
};
function flac(...fields: string[]) {
	const data = Buffer.concat([
		u32(0),
		u32(fields.length),
		...fields.flatMap((f) => [u32(Buffer.byteLength(f)), Buffer.from(f)]),
	]);
	const length = Buffer.alloc(3);
	length.writeUIntBE(data.length, 0, 3);
	return Buffer.concat([Buffer.from("fLaC"), Buffer.of(0x84), length, data]);
}
function mp3(version: number) {
	const frames = Buffer.concat(
		Object.entries({ TIT2: "Example", TPE1: "Crème", TALB: "Set B", TPOS: "3/4", TRCK: "09/12" }).map(
			([key, value]) => {
				const text = Buffer.concat([Buffer.of(3), Buffer.from(value)]);
				return Buffer.concat([Buffer.from(key), Buffer.of(0, 0, 0, text.length, 0, 0), text]);
			},
		),
	);
	return Buffer.concat([Buffer.from("ID3"), Buffer.of(version, 0, 0, 0, 0, 0, frames.length), frames]);
}
function item(meta: Partial<ServerTrack> = {}): Track {
	return {
		id: crypto.randomUUID(),
		title: "Demo",
		...meta,
		async load() {
			throw new Error("no downloads");
		},
	};
}

test("local FLAC tags override the filename, filter by every facet, and keep IDs stable only for this library", async () => {
	const input = new File(
		[flac("ARTIST=Élise", "ALBUM=Set A", "title=Sample", "discnumber=2/3", "TRACKNUMBER=10")],
		"recording.FLAC",
	);
	Object.defineProperty(input, "webkitRelativePath", { value: "TopSecret/Subset/recording.FLAC" });
	const lib = local([input]);
	const tracks = await readTags(lib.tracks);
	const found = discover(tracks, {
		text: "elise recording",
		album: "Set A",
		artist: "Elise",
		disc: 2,
		track: 10,
		type: ".FLAC",
		filename: "recording.FLAC",
		directory: "Subset",
		title: "sample",
	});
	assert.equal(found.total, 1);
	assert.equal(found.entries[0].id, lib.tracks[0].id);
	assert.notEqual(found.entries[0].id, local([input]).tracks[0].id);
	assert.equal(found.entries[0].title, "Sample");
	assert.deepEqual(found.facets.type, [{ value: "flac", count: 1 }]);
	assert.doesNotMatch(JSON.stringify(found), /TopSecret|webkit|load/);
});

test("ID3v2.3 and 2.4, malformed or unsupported tags, abort and remote isolation", async () => {
	const files = [
		new File([mp3(3)], "alpha.mp3"),
		new File([mp3(4)], "beta.mp3"),
		new File([flac("TRACKNUMBER=x").subarray(0, 10)], "fallback.flac"),
		new File(["not a tag"], "raw.wav"),
	];
	const remote = item({ type: "flac" });
	const all = [...local(files).tracks, remote];
	const results = await readTags(all);
	assert.equal(discover(results, { artist: "creme", album: "set b", title: "Example", disc: 3, track: 9 }).total, 2);
	assert.deepEqual(
		results.map((t) => t.title),
		["Example", "Example", "fallback", "raw", "Demo"],
	);
	assert.equal(results[4], remote);
	assert.equal(discover(results, { title: "raw", artist: "unknown" }).total, 0);
	await assert.rejects(readTags(all, AbortSignal.abort()), { name: "AbortError" });
});

test("numeric album order, tolerant spelling, exact before fuzzy, missing tags and ambiguous names", () => {
	const tracks = [
		item({ album: "One", artist: "Summer", track: 1, disc: 2 }),
		item({ album: "One", artist: "Summer", track: 10 }),
		item({ album: "One", artist: "Summer", track: 2 }),
		item({ artist: "Simmer" }),
		item({ filename: "audio.flac", type: "flac" }),
	];
	assert.deepEqual(
		filterTracks(tracks, { artist: "Sumer" }).map((t) => t.track),
		[2, 10, 1],
	);
	assert.equal(discover(tracks, { artist: "summer" }).total, 3);
	assert.equal(discover(tracks, { text: "sumemr one" }).total, 3);
	assert.equal(discover(tracks, { title: "demo" }).total, 5);
	assert.equal(discover(tracks, { text: "!?" }).total, 0);
	assert.equal(discover(tracks, { track: 99 }).total, 0);
	assert.equal(discover(tracks, { type: "mp3" }).total, 0);
	assert.deepEqual(discover(tracks, {}).facets.artist, [
		{ value: "Summer", count: 3 },
		{ value: "Simmer", count: 1 },
	]);
});

test("facets count the whole filtered set, not just the page; path and token fields stay private", () => {
	const tracks = Array.from({ length: 40 }, (_, i) =>
		item({
			title: `No. ${40 - i}`,
			type: "flac",
			artist: `Name ${i}`,
			album: "Collection",
			directory: "/fixture/personal",
			detail: "private",
			filename: "https://example.invalid/key",
			track: 40 - i,
		}),
	);
	const result = discover(tracks, { offset: 2, limit: 100 });
	assert.equal(result.total, 40);
	assert.equal(result.entries.length, 20);
	assert.equal(result.entries[0].title, "No. 3");
	assert.equal(result.facets.artist.length, 5);
	assert.equal(result.facets.album[0].count, 40);
	assert.doesNotMatch(JSON.stringify(result), /personal|private|example.invalid/);
	assert.deepEqual(discover(tracks, { offset: 40 }).entries, []);
});

test("free text indexes selected relative folders privately; only confident disc and track numbers count", async () => {
	const names = [
		"CD1-12 Take.flac",
		"Disc 1 - 2 - Take.flac",
		"D2T04 Take.flac",
		"03. Take.flac",
		"1984 - Take.flac",
		"99 Stones.flac",
	];
	const files = names.map((name) =>
		Object.defineProperty(new File(["notags"], name), "webkitRelativePath", {
			value: `Artistname/Set/Disc 3/${name}`,
		}),
	);
	const tracks = await readTags(local(files).tracks);
	const result = discover(tracks, { text: "artistname take" });
	assert.deepEqual(
		result.entries.map((t) => [t.disc, t.track]),
		[
			[1, 2],
			[1, 12],
			[2, 4],
			[3, 3],
			[3, undefined],
		],
	);
	assert.equal(tracks[5].track, undefined);
	assert.doesNotMatch(JSON.stringify(result), /Artistname|Set/);
	const tagged = new File([flac("TRACKNUMBER=1", "DISCNUMBER=2")], "CD3-07 Fixture.flac");
	const [first] = await readTags(local([tagged]).tracks);
	assert.equal(first.disc, 2);
	assert.equal(first.track, 1);
});
