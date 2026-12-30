import { audioMime, limit } from "../../local.ts";
import { fileLabels, fileType, ordinal, textLabel } from "../../metadata.ts";
import type { ServerTrack, SourceProps } from "../../provider.ts";

export const servers = {
	navidrome: { name: "Navidrome / OpenSubsonic", credential: "Player API key" },
	jellyfin: { name: "Jellyfin", credential: "Personal access token" },
	plex: { name: "Plex Media Server", credential: "Personal Plex token" },
};
export type Server = keyof typeof servers;

type Metadata = Record<string, unknown>;
type Params = Record<string, string>;
type Read = (path: string, params?: Params) => Promise<Metadata>;
type Song = Omit<ServerTrack, "load" | "detail"> & { path: string; params?: Params };
const pageSize = 250;
const maxTracks = 10_000;
const MiB = 1024 * 1024;

export class LibraryError extends Error {}
const badReply = () => new LibraryError("Unexpected response. Check the server URL and library format.");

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

async function boundedBlob(response: Response, max: number) {
	if (!response.body) throw badReply();
	if (Number(response.headers.get("content-length")) > max) {
		await response.body.cancel();
		throw new LibraryError(`Response exceeds ${max / MiB} MiB.`);
	}
	const reader = response.body.getReader();
	const chunks: BlobPart[] = [];
	let bytes = 0;
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		bytes += value.byteLength;
		if (bytes > max) {
			await reader.cancel();
			throw new LibraryError(`Response exceeds ${max / MiB} MiB.`);
		}
		chunks.push(value);
	}
	if (!bytes) throw badReply();
	return new Blob(chunks, { type: response.headers.get("content-type") || "" });
}

function plexSource(row: Metadata, supports: SourceProps["supports"]) {
	let best: Pick<Song, "filename" | "path" | "type" | "codec" | "bytes"> | undefined;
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
		const bytes =
			typeof part.size === "string" && /^\d+$/.test(part.size)
				? Number(part.size)
				: typeof part.size === "number"
					? part.size
					: undefined;
		const playable = (bytes === undefined || bytes <= limit) && mime && supports?.(mime, "blob");
		const lossless = codec === "alac" || (codec ?? type) === "flac" || codec === "pcm";
		const rank = playable ? (lossless ? 2 : 1) : 0;
		if (rank > score) {
			best = { path: path.slice(1), type, codec, bytes, filename: fileLabels(part.file).filename };
			score = rank;
		}
		if (!supports || score === 2) break;
	}
	if (!best) throw badReply();
	return best;
}
async function* songs(kind: Server, read: Read, supports: SourceProps["supports"]): AsyncGenerator<Song> {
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
				yield {
					id: identifier(row.ratingKey),
					title: label(row.title),
					...plexSource(row, supports),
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
	async function request(path: string, params: Params, signal: AbortSignal, audio: boolean) {
		const active = AbortSignal.any([controller.signal, signal, AbortSignal.timeout(audio ? 120_000 : 20_000)]);
		active.throwIfAborted();
		const url = new URL(`${base}/${path}`);
		const headers = new Headers({ Accept: audio ? "audio/*, application/octet-stream" : "application/json" });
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
			if (response.status === 401 || response.status === 403)
				throw new LibraryError("Access denied. Check your personal token and library permissions.");
			if (!response.ok) throw new LibraryError(`Music server returned ${response.status}. Check your server URL.`);
			if (audio && !/^(audio\/|application\/octet-stream\b)/i.test(response.headers.get("content-type") ?? ""))
				throw badReply();
			const blob = await boundedBlob(response, audio ? limit : 4 * MiB);
			active.throwIfAborted();
			return blob;
		} catch (error) {
			active.throwIfAborted();
			if (error instanceof LibraryError) throw error;
			throw new LibraryError("Server unavailable. Check HTTPS, your connection and browser access (CORS).");
		}
	}
	async function read(path: string, params: Params = {}) {
		const content = await (await request(path, params, setup, false)).text();
		try {
			return object(JSON.parse(content));
		} catch {
			throw badReply();
		}
	}
	try {
		const tracks = new Map<string, ServerTrack>();
		for await (const song of songs(kind, read, supports)) {
			if (tracks.size >= maxTracks)
				throw new LibraryError(`Libraries larger than ${maxTracks} tracks aren't supported yet.`);
			if (tracks.has(song.id)) throw badReply();
			const id = crypto.randomUUID();
			tracks.set(song.id, {
				id,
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
				load: (signal) => request(song.path, song.params ?? {}, signal, true),
			});
		}
		setup.throwIfAborted();
		if (!tracks.size) throw new LibraryError("No audio tracks found for this account.");
		return { name: servers[kind].name, tracks: [...tracks.values()], dispose };
	} catch (error) {
		dispose();
		throw error;
	}
}
