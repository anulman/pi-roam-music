import assert from "node:assert/strict";
import test from "node:test";
import { local } from "../local.ts";
import { fileLabels, withFolders } from "../metadata.ts";
import { Player } from "../player.ts";
import type { Track } from "../provider.ts";
import { Output } from "./fixture.ts";

const title = "08 - Kite Parade";
function copy(type: string, parent = "Demo/Disc 1", stem = title): Track {
	const name = `${stem}.${type}`;
	const path = `${parent}/${name}`;
	return withFolders(
		{
			...fileLabels(name, path),
			title: stem,
			id: crypto.randomUUID(),
			file: {
				size: 24,
				async read() {
					throw Error("unexpected read");
				},
			},
		},
		path,
	);
}
function setup(tracks: readonly Track[], supports = (_mime: string) => true, route?: "blob" | "range") {
	const player = new Player();
	const out = Object.assign(new Output(), { supports, preparedRoute: () => route });
	player.bindPort("owner", () => out);
	player.connect("owner", { name: "Synthetic", tracks }, 0);
	player.execute({ cmd: "replace", ids: tracks.map((t) => t.id) });
	const before = player.queueState();
	const play = (query: string) => player.control({ cmd: "play", query });
	function unchanged() {
		assert.deepEqual(player.queueState(), before);
		assert.deepEqual(player.queue.entries, tracks);
		assert.equal(
			out.commands.some((c) => c.type === "play"),
			false,
		);
	}
	return { player, out, play, unchanged };
}

test("numbered literal filename works with a playable route; search alone proves no support", () => {
	for (const allowed of [true, false]) {
		const { player, play, unchanged } = setup([copy("flac"), copy("m4a")], () => allowed);
		const search = player.control({ cmd: "search", search: { text: "Kite Parade" } });
		assert.ok("entries" in search && search.entries.length === 2);
		assert.deepEqual(play(`${title}.FLAC`), allowed ? { accepted: true } : { error: "unavailable" });
		if (!allowed) unchanged();
	}
});

test("exact filename wins over longer filenames and a track title containing the extension", () => {
	const file = copy("flac");
	const other = copy("mp3", "Other", `1${title}`);
	other.title = `${title}.flac`;
	const { player, play } = setup([other, copy("flac", "Elsewhere", `1${title}`), file]);
	assert.deepEqual(play(`${title}.flac`), { accepted: true });
	assert.equal(player.track, file);
});

test("same numbered stem without tags: choose one playable lossless copy, once, independent of order; revoke stops it", () => {
	for (const query of [title, "Kite Parade"]) {
		const tracks = [copy("m4a"), copy("flac")];
		const { player, out, play } = setup(query === title ? tracks : tracks.reverse());
		assert.deepEqual(play(query), { accepted: true });
		assert.equal(player.track?.type, "flac");
		assert.equal(player.queue.entries.length, 1);
		assert.equal(out.commands.filter((c) => c.type === "play").length, 1);
		player.revokeAccess();
		assert.equal(out.items, undefined);
	}
});

test("format requests never substitute; unsupported or missing explicit choices leave queue alone", () => {
	for (const query of [`${title}.m4a`, "Kite Parade M4A"]) {
		const { player, play } = setup([copy("flac"), copy("m4a")]);
		assert.deepEqual(play(query), { accepted: true });
		assert.equal(player.track?.type, "m4a");
	}
	const { player, play, unchanged } = setup([copy("flac"), copy("m4a")], (mime) => mime === "audio/mp4");
	assert.deepEqual(play("Kite Parade FLAC"), { error: "unavailable" });
	assert.deepEqual(play("Kite Parade ALAC"), { error: "no_match" });
	unchanged();
	assert.deepEqual(play(title), { accepted: true });
	assert.equal(player.track?.type, "m4a");
});

test("codec evidence beats extension; no lossless or lossy tie-breaking by file order", () => {
	const alac = { ...copy("m4a"), codec: "alac" };
	const { player, play } = setup([alac, { ...copy("flac"), codec: "aac" }]);
	assert.deepEqual(play(title), { accepted: true });
	assert.equal(player.track, alac);
	for (const tracks of [
		[alac, copy("flac")],
		[copy("mp3"), copy("m4a")],
	]) {
		const tied = setup(tracks);
		assert.deepEqual(tied.play(title), { error: "ambiguous" });
		tied.unchanged();
	}
});

test("do not rank across different releases, artists, versions, duplicate formats or positions even with one playable", () => {
	for (const other of [
		copy("mp3", "Else/Disc 1"),
		{ ...copy("mp3"), artist: "Other" },
		{ ...copy("mp3"), album: "Other" },
		{ ...copy("mp3"), track: 9 },
		{ ...copy("mp3"), disc: 2 },
		copy("mp3", "Demo/Disc 1", `${title} (Live)`),
		copy("flac"),
	]) {
		const { play, unchanged } = setup([copy("flac"), other], (mime) => mime === "audio/flac");
		assert.deepEqual(play("Kite Parade"), { error: "ambiguous" });
		unchanged();
	}
});

test("incompatible prepared file routes fail before queue replacement", () => {
	const localTracks = local([new File(["fixture"], `${title}.flac`)]).tracks;
	for (const route of ["blob", "range"] as const) {
		const { player, play, unchanged } = setup(route === "blob" ? [copy("flac")] : localTracks, undefined, route);
		assert.deepEqual(play(`${title}.flac`), { error: "unavailable" });
		assert.match(player.error, /Stop Voice/);
		unchanged();
	}
});

test("a missing explicit filename never selects a suffix match, another edition or a bare extension", () => {
	const { play, unchanged } = setup([copy("flac", "Other", `1${title}`), copy("m4a", "Other", `${title} (Live)`)]);
	for (const query of [`${title}.flac`, "Kite Parade M4A", ".flac"])
		assert.deepEqual(play(query), { error: "no_match" });
	unchanged();
});

test("selected folders preserve exact sibling identity, even where search terms collide; loose files do not", () => {
	function files(paths: string[]) {
		return local(
			paths.map((path) => {
				const file = new File(["fixture"], path.split("/").at(-1)!);
				Object.defineProperty(file, "webkitRelativePath", { value: path.includes("/") ? path : "" });
				return file;
			}),
		).tracks;
	}
	const stem = "08 Kite Parade";
	for (const [a, b] of [
		["", ""],
		["Artist One/Disc 1/", "Artist/One/Disc 1/"],
	]) {
		const { play, unchanged } = setup(files([`${a}${stem}.mp3`, `${b}${stem}.flac`]));
		assert.deepEqual(play(stem), { error: "ambiguous" });
		unchanged();
	}
	const { player, play } = setup(files([`Label/Album/${stem}.mp3`, `Label/Album/${stem}.flac`]));
	assert.deepEqual(play(stem), { accepted: true });
	assert.equal(player.track?.type, "flac");
});

test("an explicit codec can select a labeled ALAC in M4A, not a nonexistent .alac file", () => {
	const alac = { ...copy("m4a"), codec: "alac" };
	const { player, play, unchanged } = setup([alac, copy("flac")]);
	assert.deepEqual(play(`${title}.alac`), { error: "no_match" });
	unchanged();
	assert.deepEqual(play("Kite Parade ALAC"), { accepted: true });
	assert.equal(player.track, alac);
});

test("no candidate supported and named library both refuse without a dispatch", () => {
	const tracks = [copy("m4a"), copy("flac")];
	const blocked = setup(tracks, () => false);
	assert.deepEqual(blocked.play(title), { error: "unavailable" });
	blocked.unchanged();
	const named = setup(tracks);
	named.player.library!.named = "fixture";
	assert.deepEqual(named.play(title), { error: "unavailable" });
	named.unchanged();
});
