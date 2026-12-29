import { fileType, folderTerms, ordinal, textLabel } from "./metadata.ts";
import type { Track } from "./provider.ts";

export interface Search {
	text?: string;
	artist?: string;
	album?: string;
	title?: string;
	filename?: string;
	directory?: string;
	type?: string;
	disc?: number;
	track?: number;
	offset?: number;
	limit?: number;
	sort?: "album" | "title" | "artist";
}

const natural = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const fields = ["title", "artist", "album", "filename", "directory", "type"] as const;
type Field = (typeof fields)[number];

function normalize(text = "") {
	return text
		.normalize("NFKD")
		.toLowerCase()
		.replace(/\p{M}/gu, "")
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();
}

function close(a: string, b: string) {
	if (a.length < 4 || b.length < 4 || Math.abs(a.length - b.length) > 1 || /\d/u.test(a + b)) return false;
	if (a.length > b.length) return close(b, a);
	let i = 0;
	while (i < a.length && a[i] === b[i]) i++;
	if (a.length < b.length) return a.slice(i) === b.slice(i + 1);
	return (
		a.slice(i + 1) === b.slice(i + 1) || (a[i + 1] === b[i] && a[i] === b[i + 1] && a.slice(i + 2) === b.slice(i + 2))
	);
}

function matches(text: string, term: string, fuzzy: boolean) {
	if (text.includes(term)) return true;
	if (!fuzzy) return false;
	const words = text.split(" ");
	return term.split(" ").every((word) => words.some((candidate) => candidate === word || close(candidate, word)));
}

const cache = new WeakMap<Track, Record<Field | "text", string>>();
function index(track: Track) {
	let row = cache.get(track);
	if (!row) {
		const names = fields.map((key) => normalize(track[key]));
		const [title, artist, album, filename, directory, type] = names;
		row = {
			title,
			artist,
			album,
			filename,
			directory,
			type,
			text: [...names, normalize(folderTerms(track))].join(" "),
		};
		cache.set(track, row);
	}
	return row;
}

export function filterTracks(tracks: readonly Track[], search: Search): Track[] {
	const terms = normalize(search.text).split(" ").filter(Boolean);
	if (search.text?.trim() && !terms.length) return [];
	const filters = fields.filter((k) => search[k]?.trim()).map((key) => ({ key, term: normalize(search[key]) }));
	if (filters.some((f) => !f.term)) return [];
	const select = (fuzzy: boolean) =>
		tracks.filter((track) => {
			if (search.disc !== undefined && track.disc !== search.disc) return false;
			if (search.track !== undefined && track.track !== search.track) return false;
			if (!filters.length && !terms.length) return true;
			const row = index(track);
			return (
				filters.every(({ key, term }) =>
					key === "type" ? row.type === term : matches(row[key], term, fuzzy && key === "artist"),
				) && terms.every((term) => matches(row.text, term, fuzzy))
			);
		});
	let rows = select(false);
	if (!rows.length && (terms.length || search.artist)) rows = select(true);
	const compare = natural.compare;
	return rows.sort((a, b) => {
		if (search.sort === "title")
			return compare(a.title, b.title) || compare(a.artist || "", b.artist || "") || a.id.localeCompare(b.id);
		const artist = compare(a.artist || "", b.artist || "");
		const album = compare(a.album || a.directory || "", b.album || b.directory || "");
		return (
			(search.sort === "artist" ? artist || album : album) ||
			(a.disc ?? 1) - (b.disc ?? 1) ||
			(a.track ?? Infinity) - (b.track ?? Infinity) ||
			compare(a.title, b.title) ||
			artist ||
			compare(a.filename || "", b.filename || "") ||
			a.id.localeCompare(b.id)
		);
	});
}

function leaf(value?: string) {
	return value && /[\\/]/.test(value) ? undefined : textLabel(value);
}

function summary(track: Track) {
	return {
		id: track.id,
		title: textLabel(track.title) || "Untitled",
		artist: textLabel(track.artist),
		album: textLabel(track.album),
		filename: leaf(track.filename),
		directory: leaf(track.directory),
		type: fileType(track.type),
		disc: ordinal(track.disc),
		track: ordinal(track.track),
	};
}

function facet(tracks: readonly Track[], key: "artist" | "album" | "directory" | "type") {
	const counts = new Map<string, number>();
	for (const track of tracks) {
		const value =
			key === "directory" ? leaf(track.directory) : key === "type" ? fileType(track.type) : textLabel(track[key]);
		if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
	}
	return Array.from(counts, ([value, count]) => ({ value, count }))
		.sort((a, b) => b.count - a.count || natural.compare(a.value, b.value))
		.slice(0, 5);
}

export function discover(tracks: readonly Track[], search: Search) {
	const matches = filterTracks(tracks, search);
	const offset = Number.isSafeInteger(search.offset) ? Math.max(0, search.offset ?? 0) : 0;
	const limit = Number.isSafeInteger(search.limit) ? Math.max(1, Math.min(20, search.limit ?? 10)) : 10;
	const entries = matches.slice(offset, offset + limit).map(summary);
	const facets = {
		artist: facet(matches, "artist"),
		album: facet(matches, "album"),
		directory: facet(matches, "directory"),
		type: facet(matches, "type"),
	};
	return { total: matches.length, offset, entries, facets };
}
