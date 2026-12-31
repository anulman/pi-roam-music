import { rangeTrace } from "../../diagnostics.ts";
import { formats } from "../../local.ts";
import { fileLabels, textLabel, withFolders } from "../../metadata.ts";
import type { Library, RangeFile, Track } from "../../provider.ts";
import { identify } from "../../queue-memory.ts";

export class DropboxError extends Error {}
class Denied extends DropboxError {}
class MissingRevision extends DropboxError {}
class InterruptedDownload extends DropboxError {}
export class Expired extends DropboxError {
	constructor() {
		super("Dropbox authorization expired. Connect again with a new code.");
	}
}
export type Grant = { appKey: string; refresh: string };
const endpoint = "https://api.dropboxapi.com/oauth2/token";

const scopes = ["files.metadata.read", "files.content.read"];
const denied = "Dropbox access failed. Check the key, code and permissions, then reconnect.";
const unreachable = "Couldn’t reach Dropbox. Check your connection.";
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
	} catch (error) {
		options.signal?.throwIfAborted();
		if (options.method === "GET" && error instanceof TypeError) throw new InterruptedDownload(unreachable);
		throw new DropboxError(unreachable);
	}
	if (
		options.method === "GET" &&
		[408, 500, 502, 503, 504].includes(response.status) &&
		!response.headers.has("Retry-After")
	) {
		await response.body?.cancel().catch(() => {});
		throw new InterruptedDownload(unreachable);
	}
	if (response.status === 401) throw new Expired();
	if (
		url === endpoint &&
		response.status === 400 &&
		(await response.json().catch(() => null))?.error === "invalid_grant"
	)
		throw new Expired();
	if (response.status === 409)
		throw new MissingRevision("Dropbox couldn’t open that file or folder. Check the path and reconnect.");
	if (response.status >= 500) throw new DropboxError("Dropbox is unavailable. Try again later.");
	if (response.status === 429) throw new DropboxError("Dropbox is busy. Try again later.");
	if (!response.ok) throw new Denied(denied);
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
	const revoked = new AbortController();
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
	async function authorized(url: string, init: RequestInit, trace?: ReturnType<typeof rangeTrace>, watch?: Watch) {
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
				trace?.("request");
				watch?.("headers");
				const response = await request(url, { ...init, headers });
				if (init.signal?.aborted) {
					void response.body?.cancel().catch(() => {});
					init.signal.throwIfAborted();
				}
				trace?.("response");
				return response;
			} catch (error) {
				init.signal?.throwIfAborted();
				if (!(error instanceof Expired) || !grant || attempt) throw error;
				if (token === current) token = undefined;
			} finally {
				watch?.();
			}
		}
		throw new Expired();
	}
	const refresh = () =>
		list(
			async (...args) => {
				try {
					return await authorized(...args);
				} catch (error) {
					if (error instanceof Expired || error instanceof Denied) revoked.abort();
					throw error;
				}
			},
			signal,
			handles,
			AbortSignal.any([signal, revoked.signal]),
		);
	const tracks = await refresh();
	signal.throwIfAborted();
	return {
		name: "Dropbox",
		remembered: !!grant,
		ranges: true,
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

function backoff(ms: number, signal: AbortSignal) {
	return new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", cancel);
			resolve();
		}, ms);
		function cancel() {
			clearTimeout(timer);
			reject(signal.reason);
		}
		signal.addEventListener("abort", cancel, { once: true });
	});
}

async function readBody(
	result: Response,
	contentRange: string,
	count: number,
	signal: AbortSignal,
	trace: ReturnType<typeof rangeTrace>,
	watch?: Watch,
) {
	const reader = result.body?.getReader();
	if (!reader) throw new DropboxError(invalid);
	const cancel = () => void reader.cancel().catch(() => {});
	signal.addEventListener("abort", cancel, { once: true });
	try {
		const length = result.headers.get("Content-Length");
		if (
			result.status !== 206 ||
			result.headers.get("Content-Range") !== contentRange ||
			(length !== null && Number(length) !== count)
		)
			throw new DropboxError(invalid);
		trace?.("body");
		watch?.("body");
		const bytes = new Uint8Array(count);
		let used = 0;
		for (;;) {
			signal.throwIfAborted();
			const { done, value } = await reader.read();
			signal.throwIfAborted();
			if (done) break;
			if (!value.length || used + value.length > count) throw new DropboxError(invalid);
			bytes.set(value, used);
			used += value.length;
			watch?.("body");
		}
		if (used !== count) throw new DropboxError(invalid);
		trace?.("validated");
		return bytes;
	} catch (error) {
		if (error instanceof TypeError) throw new InterruptedDownload(unreachable);
		throw error;
	} finally {
		signal.removeEventListener("abort", cancel);
		cancel();
	}
}

type Watch = (stage?: "headers" | "body") => void;
type Authorized = (
	url: string,
	init: RequestInit,
	trace?: ReturnType<typeof rangeTrace>,
	watch?: Watch,
) => Promise<Response>;

const idleMs = 4000;
const recoveryMs = 150000;
class IdleDownload extends InterruptedDownload {}

async function timedDownload(
	signal: AbortSignal,
	ms: number,
	trace: ReturnType<typeof rangeTrace>,
	download: (signal: AbortSignal, watch?: Watch) => Promise<Uint8Array<ArrayBuffer>>,
) {
	signal.throwIfAborted();
	const attempt = new AbortController();
	const running = AbortSignal.any([signal, attempt.signal]);
	const stopped = Promise.withResolvers<never>();
	const cancel = () => stopped.reject(running.reason);
	running.addEventListener("abort", cancel, { once: true });
	let timer: ReturnType<typeof setTimeout> | undefined;
	const watch: Watch = (stage) => {
		clearTimeout(timer);
		if (stage && !running.aborted)
			timer = setTimeout(() => {
				trace?.(stage === "headers" ? "idle-headers" : "idle-body");
				attempt.abort(new IdleDownload(unreachable));
			}, ms);
	};
	try {
		return await Promise.race([stopped.promise, download(running, watch)]);
	} finally {
		watch();
		running.removeEventListener("abort", cancel);
	}
}

function rangeFile(
	authorized: Authorized,
	signal: AbortSignal,
	rev: string,
	size: number,
	authority: AbortSignal,
): RangeFile {
	let missing: AbortController | undefined;
	return {
		privateRevision() {
			missing ??= new AbortController();
			return AbortSignal.any([authority, missing.signal]);
		},
		size,
		async read(start, count, stop, purpose, active) {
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
			const trace = rangeTrace(purpose);
			const download = async (signal: AbortSignal, watch?: Watch) => {
				const result = await authorized(
					"https://content.dropboxapi.com/2/files/download",
					{
						method: "GET",
						signal,
						headers: {
							"Dropbox-API-Arg": JSON.stringify({ path: `rev:${rev}` }),
							Range: `bytes=${start}-${end}`,
						},
					},
					trace,
					watch,
				);
				return await readBody(result, `bytes ${start}-${end}/${size}`, count, signal, trace, watch);
			};
			let deadline = idleMs;
			for (let attempt = 0; ; attempt++) {
				try {
					return active?.() ? await timedDownload(combined, deadline, trace, download) : await download(combined);
				} catch (error) {
					if (error instanceof MissingRevision) missing?.abort();
					trace?.(combined.aborted ? "abort" : "failed");
					combined.throwIfAborted();
					if (!(error instanceof InterruptedDownload) || attempt >= 2 || !active?.()) throw error;
					deadline = attempt === 0 && error instanceof IdleDownload ? recoveryMs : idleMs;
					await backoff(attempt === 0 ? 200 : 800, combined);
					combined.throwIfAborted();
					if (!active()) throw error;
					trace?.("retry");
				}
			}
		},
	};
}

async function list(
	authorized: Authorized,
	signal: AbortSignal,
	handles: Map<string, string>,
	privateRevision: AbortSignal,
) {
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
		if (scanned > 50000) throw new DropboxError(tooLarge);
		for (const file of page.entries) {
			if (file?.[".tag"] !== "file" || typeof file.name !== "string" || !formats.test(file.name)) continue;
			if (file.is_downloadable === false || !Number.isSafeInteger(file.size) || file.size <= 0) continue;
			if (tracks.length >= 5000) throw new DropboxError(tooLarge);
			const { name, rev, size } = file;
			if (typeof rev !== "string" || !/^[a-f0-9]{9,128}$/i.test(rev)) throw new DropboxError(invalid);
			const relative =
				typeof file.path_display === "string" && file.path_display.startsWith("/")
					? file.path_display.slice(1)
					: undefined;
			const labels = fileLabels(name, relative);
			const title = textLabel(labels.filename?.replace(formats, "")) || labels.filename || "Untitled";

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
						file: rangeFile(authorized, signal, rev, size, privateRevision),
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
