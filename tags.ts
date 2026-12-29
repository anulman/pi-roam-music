import { selectedFiles } from "./local.ts";
import { ordinal, textLabel } from "./metadata.ts";
import type { Track } from "./provider.ts";

const utf8 = new TextDecoder();
const latin = new TextDecoder("windows-1252");
const headerLimit = 64 * 1024;
const fileLimit = 512;

type Tags = Partial<Pick<Track, "title" | "artist" | "album" | "disc" | "track">>;
function add(tags: Tags, key: string, raw: string) {
	const value = textLabel(raw);
	if (!value) return;
	switch (key) {
		case "TIT2":
		case "TITLE":
			tags.title ??= value;
			break;
		case "TPE1":
		case "ARTIST":
			tags.artist ??= value;
			break;
		case "TALB":
		case "ALBUM":
			tags.album ??= value;
			break;
		case "TRCK":
		case "TRACKNUMBER":
			if (ordinal(value)) tags.track ??= ordinal(value);
			break;
		case "TPOS":
		case "DISCNUMBER":
			if (ordinal(value)) tags.disc ??= ordinal(value);
			break;
	}
}

function id3(bytes: Uint8Array, tags: Tags) {
	const version = bytes[3];
	if ((version !== 3 && version !== 4) || bytes[5] !== 0) return;
	const size = (at: number, sync: boolean) => {
		let n = 0;
		for (const byte of bytes.subarray(at, at + 4)) {
			if (sync && byte > 127) return -1;
			n = n * (sync ? 128 : 256) + byte;
		}
		return n;
	};
	const end = Math.min(bytes.length, 10 + size(6, true));
	let at = 10;
	while (at + 10 <= end) {
		const key = latin.decode(bytes.subarray(at, at + 4));
		const length = size(at + 4, version === 4);
		const flags = bytes[at + 9];
		at += 10;
		if (length < 1 || at + length > end) return;
		if (!flags && key.startsWith("T") && length <= 2048) {
			const data = bytes.subarray(at + 1, at + length);
			const encoding = bytes[at];
			if (encoding === 0) add(tags, key, latin.decode(data));
			if (encoding === 3) add(tags, key, utf8.decode(data));
			if (encoding === 1 || encoding === 2) {
				const big = encoding === 2 || (data[0] === 254 && data[1] === 255);
				add(tags, key, new TextDecoder(big ? "utf-16be" : "utf-16le").decode(data));
			}
		}
		at += length;
	}
}

function flac(bytes: Uint8Array, tags: Tags) {
	let at = 4;
	while (at + 4 <= bytes.length) {
		const type = bytes[at];
		const length = bytes[at + 1] * 65536 + bytes[at + 2] * 256 + bytes[at + 3];
		at += 4;
		const end = at + length;
		if (end > bytes.length) return;
		if ((type & 127) === 4) {
			const view = new DataView(bytes.buffer, bytes.byteOffset + at, length);
			if (length < 8) return;
			let p = 4 + view.getUint32(0, true);
			if (p + 4 > length) return;
			const count = Math.min(256, view.getUint32(p, true));
			p += 4;
			for (let i = 0; i < count && p + 4 <= length; i++) {
				const n = view.getUint32(p, true);
				p += 4;
				if (p + n > length) return;
				if (n <= 2048) {
					const raw = utf8.decode(bytes.subarray(at + p, at + p + n));
					const split = raw.indexOf("=");
					if (split > 0) add(tags, raw.slice(0, split).toUpperCase(), raw.slice(split + 1));
				}
				p += n;
			}
			return;
		}
		if (type & 128) return;
		at = end;
	}
}

export async function readTags(tracks: readonly Track[], signal?: AbortSignal): Promise<Track[]> {
	const results = Array.from(tracks);
	let next = 0;
	let reads = 0;
	async function worker() {
		while (next < tracks.length && reads < fileLimit) {
			signal?.throwIfAborted();
			const i = next++;
			const track = tracks[i];
			const file = selectedFiles.get(track);
			if (!file || (track.type !== "mp3" && track.type !== "flac")) continue;
			reads++;
			let header: ArrayBuffer;
			try {
				header = await file.slice(0, headerLimit).arrayBuffer();
			} catch {
				continue;
			}
			const bytes = new Uint8Array(header);
			const tags: Tags = {};
			if (latin.decode(bytes.subarray(0, 4)) === "fLaC") flac(bytes, tags);
			else if (latin.decode(bytes.subarray(0, 3)) === "ID3") id3(bytes, tags);
			results[i] = { ...track, ...tags, detail: tags.artist || track.detail };
			selectedFiles.set(results[i], file);
		}
	}
	await Promise.all([worker(), worker(), worker(), worker()]);
	signal?.throwIfAborted();
	return results;
}
