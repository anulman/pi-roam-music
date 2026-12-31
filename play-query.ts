import { filterTracks } from "./discovery.ts";
import { siblingStem } from "./metadata.ts";
import type { Track } from "./provider.ts";

const numberPrefix = /^(?:track[ _-]*)?\d{1,3}[ ._-]+/;

function candidates(tracks: readonly Track[], text: string) {
	const files = tracks.filter((t) => t.filename?.toLowerCase() === text);
	if (files.length) return files;
	const suffix = /[.\s](flac|m4a|m4b|alac|aac|mp3|mp4|wav|aif|aiff|ogg|oga|opus|weba|caf)$/.exec(text);
	if (suffix) {
		text = text.slice(0, suffix.index).trim();
		const format = suffix[1];
		if (!text) return [];
		return tracks.filter((t) => {
			if (t.type !== format && (suffix[0].startsWith(".") || t.codec !== format)) return false;
			const stem = t.filename?.toLowerCase().replace(/\.[^.]+$/, "");
			return t.title.toLowerCase() === text || stem === text || stem?.replace(numberPrefix, "") === text;
		});
	}
	const exact = tracks.filter((t) => t.title.toLowerCase() === text);
	if (exact.length) return exact;
	return filterTracks(tracks, { text }).filter((t) =>
		[t.title, t.filename].some((label) => label?.toLowerCase().includes(text)),
	);
}

function variants(matches: Track[]) {
	const [first] = matches;
	const stem = siblingStem(first);
	if (!stem || new Set(matches.map((t) => t.type)).size !== matches.length) return false;
	if (!first.track && !numberPrefix.test(first.filename?.toLowerCase() ?? "") && !(first.artist && first.album))
		return false;
	return matches.every(
		(t) =>
			t.type &&
			siblingStem(t) === stem &&
			t.track === first.track &&
			t.disc === first.disc &&
			t.title === first.title &&
			t.artist === first.artist &&
			t.album === first.album,
	);
}

function lossless(track: Track) {
	const codec = track.codec ?? track.type;
	return codec === "flac" || codec === "alac" || codec === "pcm";
}

export function resolveQuery(
	tracks: readonly Track[],
	text: string,
	playable: (track: Track) => boolean,
): { track: Track } | { error: "no_match" | "ambiguous" | "unavailable" } {
	const matches = candidates(tracks, text);
	if (!matches.length) return { error: "no_match" };
	if (matches.length > 1 && !variants(matches)) return { error: "ambiguous" };
	const supported = matches.filter(playable);
	if (!supported.length) return { error: "unavailable" };
	const preferred = supported.filter(lossless);
	const best = preferred.length ? preferred : supported;
	return best.length === 1 ? { track: best[0] } : { error: "ambiguous" };
}
