import { formats, limit } from "../../local.ts";
import { fileLabels, textLabel, withFolders } from "../../metadata.ts";
import type { FlacFile, Library, Track } from "../../provider.ts";
import { identify } from "../../queue-memory.ts";

export class DropboxError extends Error {}
export class Expired extends DropboxError {
	constructor() {
		super("Dropbox authorization expired. Connect again with a new code.");
	}
}
export type Grant = { appKey: string; refresh: string };
const endpoint = "https://api.dropboxapi.com/oauth2/token";

const scopes = ["files.metadata.read", "files.content.read"];
const mime: Record<string, string> = {
	mp3: "mpeg",
	m4a: "mp4",
	opus: "ogg",
	aif: "aiff",
};
const denied = "Dropbox access failed. Check the key, code and permissions, then reconnect.";
const tooLarge = "Too many entries. Choose a smaller Dropbox folder.";
const invalid = "Unexpected response from Dropbox.";

function base64url(bytes: Uint8Array) {
	return btoa(String.fromCharCode(...bytes))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replaceAll("=", "");
}

async function request(url: string, options: RequestInit): Promise<Response> {
	let response: Response;
	try {
		response = await fetch(url, {
			method: "POST",
			cache: "no-store",
			credentials: "omit",
			redirect: "error",
			referrerPolicy: "no-referrer",
			...options,
		});
	} catch {
		options.signal?.throwIfAborted();
		throw new DropboxError("Couldn’t reach Dropbox. Check your connection.");
	}
	if (response.status === 401) throw new Expired();
	if (
		url === endpoint &&
		response.status === 400 &&
		(await response.json().catch(() => null))?.error === "invalid_grant"
	)
		throw new Expired();
	if (response.status === 409)
		throw new DropboxError("Dropbox couldn’t open that file or folder. Check the path and reconnect.");
	if (response.status >= 500) throw new DropboxError("Dropbox is unavailable. Try again later.");
	if (response.status === 429) throw new DropboxError("Dropbox is busy. Try again later.");
	if (!response.ok) throw new DropboxError(denied);
	return response;
}

function checkToken(data: Record<string, unknown> | null, renewed = false) {
	if (!data || typeof data.access_token !== "string" || !data.access_token || data.access_token.length > 8192)
		throw new DropboxError(denied);
	if (!renewed || data.scope !== undefined) {
		if (typeof data.scope !== "string") throw new DropboxError(denied);
		const granted = data.scope.trim().split(/\s+/);
		if (
			!scopes.every((s) => granted.includes(s)) ||
			granted.some((s) => !scopes.includes(s) && s !== "account_info.read")
		)
			throw new DropboxError(denied);
	}
	const duration = data.expires_in;
	if (duration !== undefined && (typeof duration !== "number" || !Number.isSafeInteger(duration) || duration <= 0))
		throw new DropboxError(invalid);
	return { access: data.access_token, expires: Date.now() + 1000 * Math.min(14400, duration ?? 14400) };
}

async function library(pending: AbortSignal, grant?: Grant, initial?: ReturnType<typeof checkToken>): Promise<Library> {
	const closed = new AbortController();
	const signal = AbortSignal.any([pending, closed.signal]);
	const handles = new Map<string, string>();
	let token = initial;
	let renewing: Promise<ReturnType<typeof checkToken>> | undefined;
	async function renew() {
		if (!grant) throw new Expired();
		signal.throwIfAborted();
		const result = await request(endpoint, {
			signal,
			body: new URLSearchParams({
				grant_type: "refresh_token",
				client_id: grant.appKey,
				refresh_token: grant.refresh,
			}),
		});
		const value = checkToken(await result.json().catch(() => null), true);
		signal.throwIfAborted();
		token = value;
		return value;
	}
	async function authorized(url: string, init: RequestInit) {
		for (let attempt = 0; attempt < 2; attempt++) {
			signal.throwIfAborted();
			init.signal?.throwIfAborted();
			let current = token;
			if (!current || current.expires <= Date.now() + 30000) {
				renewing ??= renew().finally(() => {
					renewing = undefined;
				});
				current = await renewing;
			}
			signal.throwIfAborted();
			init.signal?.throwIfAborted();
			const headers = new Headers(init.headers);
			headers.set("Authorization", `Bearer ${current.access}`);
			try {
				return await request(url, { ...init, headers });
			} catch (error) {
				if (!(error instanceof Expired) || !grant || attempt) throw error;
				if (token === current) token = undefined;
			}
		}
		throw new Expired();
	}
	const refresh = () => list(authorized, signal, handles);
	const tracks = await refresh();
	signal.throwIfAborted();
	return {
		name: "Dropbox",
		remembered: !!grant,
		tracks,
		refresh,
		dispose: () => {
			closed.abort();
			token = undefined;
			grant = undefined;
		},
	};
}

export function restoreDropbox(grant: Grant, pending: AbortSignal) {
	return library(pending, grant);
}

function flacFile(authorized: typeof request, signal: AbortSignal, rev: string, size: number): FlacFile {
	return {
		size,
		async read(start, count, stop) {
			const end = start + count - 1;
			if (
				!Number.isSafeInteger(start) ||
				!Number.isSafeInteger(count) ||
				start < 0 ||
				count < 1 ||
				count > 256 * 1024 ||
				end >= size
			)
				throw new DropboxError(invalid);
			const combined = AbortSignal.any([stop, signal]);
			combined.throwIfAborted();
			const result = await authorized("https://content.dropboxapi.com/2/files/download", {
				method: "GET",
				signal: combined,
				headers: { "Dropbox-API-Arg": JSON.stringify({ path: `rev:${rev}` }), Range: `bytes=${start}-${end}` },
			});
			const reader = result.body?.getReader();
			if (!reader) throw new DropboxError(invalid);
			const cancel = () => void reader.cancel().catch(() => {});
			combined.addEventListener("abort", cancel, { once: true });
			try {
				const length = result.headers.get("Content-Length");
				if (
					result.status !== 206 ||
					result.headers.get("Content-Range") !== `bytes ${start}-${end}/${size}` ||
					(length !== null && Number(length) !== count)
				)
					throw new DropboxError(invalid);
				const bytes = new Uint8Array(count);
				let used = 0;
				for (;;) {
					combined.throwIfAborted();
					const { done, value } = await reader.read();
					combined.throwIfAborted();
					if (done) break;
					if (!value.length || used + value.length > count) throw new DropboxError(invalid);
					bytes.set(value, used);
					used += value.length;
				}
				if (used !== count) throw new DropboxError(invalid);
				return bytes;
			} finally {
				combined.removeEventListener("abort", cancel);
				cancel();
			}
		},
	};
}

async function list(authorized: typeof request, signal: AbortSignal, handles: Map<string, string>) {
	const tracks: Track[] = [];
	const seen = new Set<string>();
	let cursor: string | undefined;
	let scanned = 0;
	for (;;) {
		signal.throwIfAborted();
		const response = await authorized(`https://api.dropboxapi.com/2/files/list_folder${cursor ? "/continue" : ""}`, {
			signal,
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(
				cursor ? { cursor } : { path: "", recursive: true, include_non_downloadable_files: false, limit: 1000 },
			),
		});
		const page = await response.json().catch(() => null);
		if (!Array.isArray(page?.entries) || typeof page.has_more !== "boolean") throw new DropboxError(invalid);
		scanned += page.entries.length;
		if (scanned > 5000) throw new DropboxError(tooLarge);
		for (const file of page.entries) {
			if (file?.[".tag"] !== "file" || typeof file.name !== "string" || !formats.test(file.name)) continue;
			if (file.is_downloadable === false || !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > limit)
				continue;
			const { name, rev, size } = file;
			if (typeof rev !== "string" || !/^[a-f0-9]{9,128}$/i.test(rev)) throw new DropboxError(invalid);
			const relative =
				typeof file.path_display === "string" && file.path_display.startsWith("/")
					? file.path_display.slice(1)
					: undefined;
			const labels = fileLabels(name, relative);
			const title = textLabel(labels.filename?.replace(formats, "")) || labels.filename || "Untitled";
			const ext = labels.type || "";
			const identity =
				typeof file.id === "string" && /^id:[A-Za-z0-9_-]{1,256}$/.test(file.id)
					? JSON.stringify([file.id, rev, size])
					: undefined;
			const id = handles.get(identity ?? rev) ?? crypto.randomUUID();
			handles.set(identity ?? rev, id);
			tracks.push(
				withFolders<Track>(
					{
						...labels,
						id,
						title,
						detail: labels.directory,
						flac: ext === "flac" ? flacFile(authorized, signal, rev, size) : undefined,
						async load(stop) {
							const combined = AbortSignal.any([stop, signal]);
							combined.throwIfAborted();
							const result = await authorized("https://content.dropboxapi.com/2/files/download", {
								signal: combined,
								headers: {
									"Dropbox-API-Arg": JSON.stringify({ path: `rev:${rev}` }),
								},
							});
							const length = result.headers.get("Content-Length");
							if (length && Number(length) !== size) throw new DropboxError(invalid);
							const reader = result.body?.getReader();
							if (!reader) throw new DropboxError(invalid);
							const chunks: BlobPart[] = [];
							let bytes = 0;
							for (;;) {
								const { done, value } = await reader.read();
								if (done) break;
								bytes += value.byteLength;
								if (bytes > size) {
									await reader.cancel();
									throw new DropboxError(invalid);
								}
								chunks.push(value);
							}
							combined.throwIfAborted();
							if (bytes !== size) throw new DropboxError(invalid);
							return new Blob(chunks, { type: `audio/${mime[ext] ?? ext}` });
						},
					},
					relative,
				),
			);
			if (identity) identify(tracks[tracks.length - 1], identity);
		}
		if (!page.has_more) break;
		cursor = page.cursor;
		if (typeof cursor !== "string" || !cursor || seen.has(cursor)) throw new DropboxError(invalid);
		if (seen.size >= 49) throw new DropboxError(tooLarge);
		seen.add(cursor);
	}
	return tracks.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
}

export async function beginDropbox(appKey: string, save?: (grant: Grant, signal: AbortSignal) => Promise<void>) {
	const client_id = appKey.trim();
	if (!/^[a-z0-9_-]{5,64}$/i.test(client_id))
		throw new DropboxError("Enter your Dropbox app key, not the app secret.");
	if (!crypto.subtle || !AbortSignal.any)
		throw new DropboxError("Use a current browser over HTTPS or choose synced files.");
	const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
	const params = new URLSearchParams({
		client_id,
		response_type: "code",
		token_access_type: save ? "offline" : "online",
		scope: scopes.join(" "),
		code_challenge_method: "S256",
		code_challenge: base64url(new Uint8Array(digest)),
	});
	return {
		url: `https://www.dropbox.com/oauth2/authorize?${params}`,
		async complete(code: string, pending: AbortSignal): Promise<Library> {
			pending.throwIfAborted();
			const result = await request(endpoint, {
				signal: pending,
				body: new URLSearchParams({
					grant_type: "authorization_code",
					client_id,
					code: code.trim(),
					code_verifier: verifier,
				}),
			});
			const data = await result.json().catch(() => null);
			const token = checkToken(data);
			let grant: Grant | undefined;
			if (save) {
				if (typeof data.refresh_token !== "string" || !data.refresh_token || data.refresh_token.length > 4096)
					throw new DropboxError("Dropbox did not enable offline access. Authorize again or turn off Remember.");
				grant = { appKey: client_id, refresh: data.refresh_token };
			}

			if (save && grant) {
				try {
					pending.throwIfAborted();
					await save(grant, pending);
					pending.throwIfAborted();
				} catch {
					throw new DropboxError(
						"Could not save this connection. Check browser storage and Pi, or connect without Remember.",
					);
				}
			}
			return library(pending, grant, token);
		},
	};
}
