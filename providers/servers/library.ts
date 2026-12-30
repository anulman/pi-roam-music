import { audioMime, limit } from "../../local.ts";
import { fileLabels, fileType, ordinal, textLabel } from "../../metadata.ts";
import type { ServerTrack, SourceProps } from "../../provider.ts";
import { badReply, LibraryError, receive, type Span, stream } from "./range.ts";

export const servers = {
	navidrome: { name: "Navidrome / OpenSubsonic", credential: "Player API key" },
	jellyfin: { name: "Jellyfin", credential: "Personal access token" },
	plex: { name: "Plex Media Server", credential: "Personal Plex token" },
};
export type Server = keyof typeof servers;

type Metadata = Record<string, unknown>;
type Params = Record<string, string>;
type Read = (path: string, params?: Params) => Promise<Metadata>;
type Song = Omit<ServerTrack, "load" | "detail" | "stream"> & { path: string; params?: Params; nativeOnly?: boolean };
type Part = { nativeOnly?: boolean; path: string; type?: string; codec?: string; bytes?: number; filename?: string };
const pageSize = 250;
const maxTracks = 10_000;
function byteSize(size: unknown) {
	const value = typeof size === "string" && /^\d+$/.test(size) ? Number(size) : size;
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}
function nativeProfile(rate: unknown, channels: unknown, depth: unknown) {
	const bits = byteSize(depth);
	return (
		(byteSize(rate) ?? 0) > 65535 ||
		(byteSize(channels) ?? 0) > 2 ||
		(bits !== undefined && bits !== 16 && bits !== 24)
	);
}
function flac(track: Part) {
	return !track.nativeOnly && track.type === "flac" && (track.codec ?? track.type) === "flac";
}

export { LibraryError } from "./range.ts";

function object(value: unknown): Metadata {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw badReply();
	return value as Metadata;
}

function list(value: unknown): Metadata[] {
	if (!Array.isArray(value)) throw badReply();
	return value.map(object);
}

function label(value: unknown): string {
	if (typeof value !== "string" || !value.trim()) throw badReply();
	return value.trim().slice(0, 512);
}

function identifier(value: unknown): string {
	const id = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : label(value);
	if (!/^[\w:-]{1,256}$/.test(id)) throw badReply();
	return id;
}

function serverBase(address: string) {
	const invalid = new LibraryError("Enter an HTTPS server URL without credentials, query or fragment.");
	if (!/^https:\/\/[^\s\\?#@]+$/i.test(address)) throw invalid;
	let url: URL;
	try {
		url = new URL(address);
	} catch {
		throw invalid;
	}
	if (!/^\/(?:[\w.-]+\/)*[\w.-]*$/.test(url.pathname)) throw invalid;
	return url.href.replace(/\/$/, "");
}

function plexSource(row: Metadata, supports: SourceProps["supports"], progressive: boolean) {
	let best: Part | undefined;
	let score = -1;
	for (const media of list(row.Media)) {
		if (!Array.isArray(media.Part) || media.Part.length !== 1) continue;
		const [part] = list(media.Part);
		const path = part.key;
		if (
			typeof path !== "string" ||
			path.length > 512 ||
			!/^\/library\/parts\/\d+\/(?:\d+\/)?file\.[a-z\d]+$/i.test(path)
		)
			continue;
		const type = fileType(media.container) ?? fileType(path.split(".").pop());
		const codec = fileType(media.audioCodec);
		const mime = audioMime(type, codec);
		const bytes = byteSize(part.size);
		const candidate = {
			nativeOnly: nativeProfile(media.audioSamplingRate, media.audioChannels, media.audioBitDepth),
			path: path.slice(1),
			type,
			codec,
			bytes,
			filename: fileLabels(part.file).filename,
		};
		const playable =
			(progressive && flac(candidate)) ||
			((bytes === undefined || bytes <= limit) && mime && supports?.(mime, "blob"));
		const lossless = codec === "alac" || (codec ?? type) === "flac" || codec === "pcm";
		const rank = playable ? (lossless ? 2 : 1) : 0;
		if (rank > score) {
			best = candidate;
			score = rank;
		}
		if (!supports || score === 2) break;
	}
	if (!best) throw badReply();
	return best;
}
async function* songs(
	kind: Server,
	read: Read,
	supports: SourceProps["supports"],
	progressive: boolean,
): AsyncGenerator<Song> {
	if (kind === "navidrome") {
		for (let offset = 0; ; offset += pageSize) {
			const response = await read("rest/search3.view", {
				query: "",
				artistCount: "0",
				albumCount: "0",
				songCount: String(pageSize),
				songOffset: String(offset),
			});
			const result = object(response["subsonic-response"]);
			if (result.status !== "ok")
				throw new LibraryError("Check your player API key and OpenSubsonic form POST support.");
			const rows = list(object(result.searchResult3).song ?? []);
			for (const row of rows) {
				if (row.isVideo || row.isDir) continue;
				const id = identifier(row.id);
				const labels = fileLabels(row.path);
				yield {
					id,
					title: label(row.title),
					artist: textLabel(row.artist),
					album: textLabel(row.album),
					disc: ordinal(row.discNumber),
					track: ordinal(row.track),
					filename: labels.filename,
					bytes: byteSize(row.size),
					nativeOnly: nativeProfile(row.samplingRate, row.channelCount, row.bitDepth),
					type: fileType(row.suffix) ?? labels.type,
					path: "rest/stream.view",
					params: { id, format: "raw" },
				};
			}
			if (rows.length < pageSize) return;
			if (offset >= maxTracks) throw badReply();
		}
	}
	if (kind === "jellyfin") {
		const userId = identifier((await read("Users/Me")).Id);
		for (let offset = 0; ; ) {
			const page = await read("Items", {
				userId,
				recursive: "true",
				includeItemTypes: "Audio",
				sortBy: "SortName",
				sortOrder: "Ascending",
				startIndex: String(offset),
				limit: String(pageSize),
				enableImages: "false",
			});
			const rows = list(page.Items);
			for (const row of rows) {
				if (row.Type !== "Audio") throw badReply();
				const id = identifier(row.Id);
				const artist = Array.isArray(row.Artists) ? row.Artists.map(label).join(", ") : undefined;
				yield {
					id,
					title: label(row.Name),
					artist: textLabel(artist),
					album: textLabel(row.Album),
					disc: ordinal(row.ParentIndexNumber),
					track: ordinal(row.IndexNumber),
					type: fileType(row.Container),
					bytes: byteSize(row.Size),
					nativeOnly: nativeProfile(row.SampleRate, row.Channels, row.BitDepth),
					path: `Audio/${id}/stream`,
					params: { static: "true" },
				};
			}
			offset += rows.length;
			if (!rows.length || offset >= Number(page.TotalRecordCount)) return;
			if (!Number.isSafeInteger(page.TotalRecordCount)) throw badReply();
		}
	}
	const sections = object((await read("library/sections")).MediaContainer);
	for (const section of list(sections.Directory ?? [])) {
		if (section.type !== "artist") continue;
		const key = identifier(section.key);
		for (let offset = 0; ; ) {
			const page = object(
				(
					await read(`library/sections/${key}/all`, {
						type: "10",
						"X-Plex-Container-Start": String(offset),
						"X-Plex-Container-Size": String(pageSize),
					})
				).MediaContainer,
			);
			const rows = list(page.Metadata ?? []);
			for (const row of rows) {
				if (row.type !== "track") throw badReply();
				const part = plexSource(row, supports, progressive);
				yield {
					id: identifier(row.ratingKey),
					title: label(row.title),
					...part,
					artist: textLabel(row.originalTitle) ?? textLabel(row.grandparentTitle),
					album: textLabel(row.parentTitle),
					disc: ordinal(row.parentIndex),
					track: ordinal(row.index),
				};
			}
			offset += rows.length;
			if (!rows.length || offset >= Number(page.totalSize) || (page.totalSize == null && rows.length < pageSize))
				break;
		}
	}
}

export async function openLibrary(
	kind: Server,
	address: string,
	credential: string,
	setup: AbortSignal,
	supports?: SourceProps["supports"],
) {
	const base = serverBase(address.trim());
	if (!/^[a-zA-Z0-9_.~+/=:-]{1,2048}$/.test(credential))
		throw new LibraryError("Enter a personal token or player key.");
	const controller = new AbortController();
	const client = crypto.randomUUID();
	function dispose() {
		credential = "";
		controller.abort();
	}
	async function request(path: string, params: Params, signal: AbortSignal, audio: boolean, span?: Span) {
		const active = AbortSignal.any([controller.signal, signal, AbortSignal.timeout(audio ? 120_000 : 20_000)]);
		active.throwIfAborted();
		const url = new URL(`${base}/${path}`);
		const headers = new Headers({ Accept: audio ? "audio/*, application/octet-stream" : "application/json" });
		if (span) headers.set("Range", `bytes=${span.start}-${span.start + span.count - 1}`);
		let body: URLSearchParams | undefined;
		if (kind === "navidrome") {
			body = new URLSearchParams({ v: "1.16.1", c: "PiSpeechMusic", f: "json", apiKey: credential, ...params });
		} else {
			url.search = new URLSearchParams(params).toString();
			if (kind === "jellyfin") {
				headers.set(
					"Authorization",
					`MediaBrowser Client="Pi Speech Music", Device="Browser", DeviceId="${client}", Version="1", Token="${credential}"`,
				);
			} else {
				headers.set("X-Plex-Token", credential);
				headers.set("X-Plex-Client-Identifier", client);
			}
		}
		try {
			const response = await fetch(url, {
				method: body ? "POST" : "GET",
				headers,
				body,
				signal: active,
				credentials: "omit",
				redirect: "error",
				cache: "no-store",
				referrerPolicy: "no-referrer",
			});
			const part = await receive(response, audio, span);
			active.throwIfAborted();
			return part;
		} catch (error) {
			active.throwIfAborted();
			if (error instanceof LibraryError) throw error;
			throw new LibraryError("Server unavailable. Check HTTPS, your connection and browser access (CORS).");
		}
	}
	async function whole(path: string, params: Params, signal: AbortSignal, audio: boolean) {
		const reply = await request(path, params, signal, audio);
		if (!reply) throw badReply();
		return reply.body;
	}
	async function read(path: string, params: Params = {}) {
		const content = await (await whole(path, params, setup, false)).text();
		try {
			return object(JSON.parse(content));
		} catch {
			throw badReply();
		}
	}
	try {
		const tracks = new Map<string, ServerTrack>();
		const progressive = supports?.("audio/flac", "range") === true;
		for await (const song of songs(kind, read, supports, progressive)) {
			if (tracks.size >= maxTracks)
				throw new LibraryError(`Libraries larger than ${maxTracks} tracks aren't supported yet.`);
			if (tracks.has(song.id)) throw badReply();
			tracks.set(song.id, {
				id: crypto.randomUUID(),
				title: textLabel(song.title) || "Untitled",
				artist: song.artist,
				album: song.album,
				filename: song.filename,
				type: song.type,
				codec: song.codec,
				bytes: song.bytes,
				disc: song.disc,
				track: song.track,
				detail: song.artist,
				async load(signal) {
					if ((song.bytes ?? 0) > limit) throw badReply();
					return whole(song.path, song.params ?? {}, signal, true);
				},
				stream:
					progressive && flac(song)
						? () =>
								stream(controller.signal, song.bytes, (signal, span) =>
									request(song.path, song.params ?? {}, signal, true, span),
								)
						: undefined,
			});
		}
		setup.throwIfAborted();
		if (!tracks.size) throw new LibraryError("No audio tracks found for this account.");
		const rows = [...tracks.values()];
		return { name: servers[kind].name, tracks: rows, ranges: rows.every((track) => track.stream), dispose };
	} catch (error) {
		dispose();
		throw error;
	}
}
