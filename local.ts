import { fileLabels, textLabel, withFolders } from "./metadata.ts";
import type { Library, Track } from "./provider.ts";

export const limit = 64 * 1024 * 1024;
const extensions = new Map([
	["mp3", "mpeg"],
	["m4a", "mp4"],
	["m4b", "mp4"],
	["ogg", "ogg"],
	["oga", "ogg"],
	["opus", "ogg"],
	["flac", "flac"],
	["wav", "wav"],
	["aac", "aac"],
	["aif", "aiff"],
	["aiff", "aiff"],
	["weba", "webm"],
	["caf", "x-caf"],
]);
export const formats = /\.(?:mp3|wav|m4a|ogg|opus|flac|aac|aif|aiff)$/i;
export function audioMime(type?: string, codec?: string) {
	if (!type) return;
	const container = extensions.get(type) ?? type;
	if (container === "mp4" && codec === "alac") return 'audio/mp4; codecs="alac"';
	if (container === "ogg" && codec === "opus") return 'audio/ogg; codecs="opus"';
	return `audio/${container}`;
}
function audioType(file: File) {
	return /^audio\/[a-z0-9.+-]+$/i.test(file.type) ? file.type : undefined;
}
export function localFormat(track: Track) {
	const file = selectedFiles.get(track);
	if (!file) return;
	if (track.type && extensions.has(track.type)) return track.type;
	const mime = audioType(file)?.toLowerCase();
	if (mime && mime.length <= 127) return mime;
}
export function trackMime(track: Track, codec?: string) {
	if (track.file?.mime) return track.file.mime;
	const local = selectedFiles.get(track);
	if (local && !extensions.has(track.type ?? "")) return audioType(local);
	return audioMime(track.type, codec);
}
export const selectedFiles = new WeakMap<Track, File>();

export function local(files: readonly File[]): Library {
	return {
		name: "Files",
		tracks: files
			.filter(
				(f) =>
					((f.name.includes(".") && extensions.has(f.name.split(".").pop()?.toLowerCase() ?? "")) ||
						audioType(f)) &&
					Number.isSafeInteger(f.size) &&
					f.size > 0,
			)
			.map((file) => {
				const labels = fileLabels(file.name, file.webkitRelativePath);
				const track: Track = {
					file: {
						size: file.size,
						async read(start, count, signal) {
							signal.throwIfAborted();
							const data = await file.slice(start, start + count).arrayBuffer();
							signal.throwIfAborted();
							return new Uint8Array(data);
						},
					},
					...labels,
					id: crypto.randomUUID(),
					title: textLabel(labels.filename?.replace(/\.[^.]+$/, "")) || labels.filename || "Untitled",
					detail: labels.directory,
				};
				selectedFiles.set(track, file);
				return withFolders(track, file.webkitRelativePath);
			}),
	};
}
