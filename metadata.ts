import type { Track } from "./provider.ts";

export function textLabel(input: unknown): string | undefined {
	if (typeof input !== "string") return;
	const text = input
		.split("\0", 1)[0]
		.replace(/[\p{Cc}\p{Cf}]/gu, " ")
		.trim();
	if (!text || /(?:^|\s)(?:[a-z]+:\/\/|[a-z]:[\\/]|\/\S|~\/|\\\\)/i.test(text)) return;
	return (
		text
			.slice(0, 100)
			.replace(/[\uD800-\uDBFF]$/, "")
			.trimEnd() || undefined
	);
}

export function ordinal(value: unknown) {
	const n = typeof value === "string" && /^\d+(?:\/\d+)?$/.test(value.trim()) ? Number.parseInt(value, 10) : value;
	return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 9999 ? n : undefined;
}

export function fileType(input: unknown) {
	return typeof input === "string" && /^[a-z0-9]{1,12}$/i.test(input) ? input.toLowerCase() : undefined;
}

// The search index flattens and truncates parent names. Never use it to infer file identity.
const stems = new WeakMap<object, string>();
export function siblingStem(track: Track) {
	return stems.get(track.file ?? track.load);
}

const folders = new WeakMap<object, string>();
function relativeFolders(relative?: string) {
	if (!relative || /^(?:[a-z]+:|[\\/~])/i.test(relative) || relative.includes("\\")) return [];
	const parts = relative.split("/").slice(0, -1);
	if (parts.includes("..") || parts.includes(".")) return [];
	return parts.map(textLabel).filter(Boolean);
}

export function withFolders<T extends Track>(track: T, relative?: string): T {
	const parts = relativeFolders(relative);
	if (
		parts.length &&
		track.filename &&
		relative &&
		relative.length <= 4096 &&
		relative.endsWith(`/${track.filename}`) &&
		track.filename.includes(".")
	) {
		stems.set(track.file ?? track.load, relative.slice(0, relative.lastIndexOf(".")));
	}
	if (parts.length > 1) folders.set(track.file ?? track.load, parts.slice(-16, -1).join(" "));
	return track;
}

export function folderTerms(track: Track) {
	return folders.get(track.file ?? track.load);
}

export function fileLabels(name: unknown, relative?: string) {
	const base = typeof name === "string" && !name.includes("://") ? name.split(/[\\/]/).pop() : undefined;
	const filename = textLabel(base);
	const type = base?.includes(".") ? fileType(base.split(".").pop()) : undefined;
	const directory = relativeFolders(relative).at(-1);
	const stem = filename?.replace(/\.[^.]+$/, "") || "";
	const discPrefix = /^(?:cd|disc|disk|d)\s*(\d{1,2})(?:[. _-]+(?:track\s*)?|t)(\d{1,3})(?=[. _-]+\S)/i.exec(stem);
	const disc = ordinal(discPrefix?.[1] ?? /^(?:cd|disc|disk)[. _-]*(\d{1,2})$/i.exec(directory || "")?.[1]);
	const track = ordinal(discPrefix?.[2] ?? /^(?:track[ _-]*)?(\d{1,3})\s*[._-]+\s*\S/i.exec(stem)?.[1]);
	return { filename, type, directory, disc, track };
}
