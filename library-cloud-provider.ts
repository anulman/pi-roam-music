import { createHash, randomBytes } from "node:crypto";
import type { Recording } from "./library-backend.ts";

import { textLabel } from "./metadata.ts";

const formats = /\.(?:wav|flac|mp3|m4a)$/i;

const scopes = ["files.metadata.read", "files.content.read"];
const api = "https://api.dropboxapi.com";
const unavailable = () => new Error("Dropbox unavailable");
type Row = Record<string, unknown>;
type Access = { value: string; expires: number };
export type Connection = { library: string; client: string; refresh: string; folder: string; path: string };

function row(value: unknown): Row {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw unavailable();
	return value as Row;
}
function field(value: unknown, limit = 8192) {
	if (typeof value !== "string" || !value.length || value.length > limit || /[\p{Cc}]/u.test(value))
		throw unavailable();
	return value;
}
function path(value: unknown) {
	const p = field(value, 1024);
	if (
		!p.startsWith("/") ||
		p.includes("\\") ||
		p
			.slice(1)
			.split("/")
			.some((s) => !s || s === "." || s === ".." || s !== s.trim())
	)
		throw unavailable();
	return p;
}
function id(value: unknown) {
	const s = field(value, 260);
	if (!/^id:[a-z0-9_-]+$/i.test(s)) throw unavailable();
	return s;
}
function privateEntry(entry: Row) {
	if (
		entry.sharing_info ||
		entry.shared_folder_id ||
		entry.parent_shared_folder_id ||
		entry.symlink_info ||
		entry.file_lock_info ||
		entry.export_info
	)
		throw unavailable();
}
export function begin(client: string, folder: string) {
	if (!/^[a-z0-9_-]{5,64}$/i.test(client)) throw unavailable();
	const verifier = randomBytes(32).toString("base64url");
	const params = new URLSearchParams({
		client_id: client,
		response_type: "code",
		token_access_type: "offline",
		scope: scopes.join(" "),
		code_challenge_method: "S256",
		code_challenge: createHash("sha256").update(verifier).digest("base64url"),
	});
	return { client, folder: path(folder), verifier, url: `https://www.dropbox.com/oauth2/authorize?${params}` };
}

async function bytes(response: Response, max: number, signal: AbortSignal) {
	const body = response.body;
	if (!body) throw unavailable();
	const reader = body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		while (true) {
			signal.throwIfAborted();
			const next = await reader.read();
			signal.throwIfAborted();
			if (next.done) break;
			size += next.value.length;
			if (!next.value.length || size > max || chunks.length >= 8192) throw unavailable();
			chunks.push(next.value);
		}
		return Buffer.concat(chunks, size);
	} finally {
		void reader.cancel().catch(() => {});
		reader.releaseLock();
	}
}

export function dropbox(fetcher: typeof fetch) {
	const cached = new Map<string, Access>();
	async function request<T>(
		url: string,
		init: RequestInit,
		signal: AbortSignal,
		parse: (response: Response) => Promise<T>,
	) {
		signal.throwIfAborted();
		try {
			const response = await fetcher(url, {
				method: "POST",
				cache: "no-store",
				credentials: "omit",
				redirect: "error",
				...init,
				signal,
			});
			try {
				signal.throwIfAborted();
				if (!response.ok) throw unavailable();
				return await parse(response);
			} finally {
				void response.body?.cancel().catch(() => {});
			}
		} catch {
			throw unavailable();
		}
	}
	function json(url: string, init: RequestInit, signal: AbortSignal, max = 65536) {
		return request(url, init, signal, async (res) =>
			row(JSON.parse((await bytes(res, max, signal)).toString("utf8"))),
		);
	}
	async function token(params: Record<string, string>, signal: AbortSignal) {
		const data = await json(`${api}/oauth2/token`, { body: new URLSearchParams(params) }, signal);
		if (params.grant_type === "authorization_code" || data.scope !== undefined) {
			const granted = field(data.scope).trim().split(/\s+/);
			if (
				!scopes.every((s) => granted.includes(s)) ||
				granted.some((s) => !scopes.includes(s) && s !== "account_info.read")
			)
				throw unavailable();
		}
		const ttl = data.expires_in;
		if (
			typeof ttl !== "number" ||
			!Number.isSafeInteger(ttl) ||
			ttl < 1 ||
			field(data.token_type).toLowerCase() !== "bearer"
		)
			throw unavailable();
		return {
			access: { value: field(data.access_token), expires: Date.now() + 1000 * Math.min(ttl, 14400) },
			refresh: data.refresh_token,
		};
	}
	function rpc(access: Access, method: string, data: Row, signal: AbortSignal) {
		return json(
			`${api}/2/files/${method}`,
			{
				headers: { Authorization: `Bearer ${access.value}`, "Content-Type": "application/json" },
				body: JSON.stringify(data),
			},
			signal,
			method === "get_metadata" ? 65536 : 4 * 1024 * 1024,
		);
	}
	async function root(access: Access, dir: string, signal: AbortSignal) {
		const result = await rpc(access, "get_metadata", { path: dir }, signal);
		privateEntry(result);
		if (result[".tag"] !== "folder") throw unavailable();
		return { folder: id(result.id), path: path(result.path_lower) };
	}
	async function connect(
		library: string,
		attempt: ReturnType<typeof begin>,
		code: string,
		signal: AbortSignal,
	): Promise<Connection> {
		const { access, refresh } = await token(
			{
				client_id: attempt.client,
				grant_type: "authorization_code",
				code: field(code, 4096),
				code_verifier: attempt.verifier,
			},
			signal,
		);
		const scope = await root(access, attempt.folder, signal);
		if (scope.path !== attempt.folder.toLowerCase()) throw unavailable();
		return { library, client: attempt.client, refresh: field(refresh, 4096), ...scope };
	}
	async function verified<T>(grant: Connection, signal: AbortSignal, perform: (a: Access) => Promise<T>) {
		const { library, client, refresh } = grant;
		let access = cached.get(library);
		if (!access || access.expires < Date.now() + 30000) {
			access = (await token({ client_id: client, refresh_token: refresh, grant_type: "refresh_token" }, signal))
				.access;
			signal.throwIfAborted();
			if (cached.size >= 64) cached.clear();
			cached.set(library, access);
		}
		try {
			const result = await perform(access);
			const current = await root(access, grant.path, signal);
			if (current.folder !== grant.folder || current.path !== grant.path) throw unavailable();
			signal.throwIfAborted();
			return result;
		} catch {
			if (cached.get(library) === access) cached.delete(library);
			throw unavailable();
		}
	}
	// list_folder tags its union entries; download returns concrete FileMetadata without a required tag.
	function recording(grant: Connection, file: Row): Recording {
		privateEntry(file);
		const size = file.size,
			rev = field(file.rev, 128),
			name = field(file.name, 255);
		const p = path(file.path_lower);
		if (
			(file[".tag"] !== undefined && file[".tag"] !== "file") ||
			!p.startsWith(`${grant.path}/`) ||
			!p.endsWith(`/${name.toLowerCase()}`) ||
			name.includes("/") ||
			!formats.test(name) ||
			file.is_downloadable === false ||
			typeof size !== "number" ||
			!Number.isSafeInteger(size) ||
			size < 1 ||
			!/^[a-f0-9]{9,128}$/i.test(rev)
		)
			throw unavailable();
		return {
			key: JSON.stringify([id(file.id), rev, size, p]),
			size,
			title: textLabel(name.replace(formats, "")) || "Untitled",
			type: name.slice(name.lastIndexOf(".") + 1).toLowerCase(),
		};
	}
	function tracks(grant: Connection, signal: AbortSignal) {
		return verified(grant, signal, async (access) => {
			const out: Recording[] = [];
			const seen = new Set<string>();
			let cursor = "",
				scanned = 0;
			for (let i = 0; i < 50; i++) {
				const page = await rpc(
					access,
					cursor ? "list_folder/continue" : "list_folder",
					cursor
						? { cursor }
						: {
								path: grant.folder,
								recursive: true,
								include_mounted_folders: false,
								include_non_downloadable_files: false,
								limit: 1000,
							},
					signal,
				);
				if (!Array.isArray(page.entries) || typeof page.has_more !== "boolean") throw unavailable();
				scanned += page.entries.length;
				if (scanned > 10000) throw unavailable();
				for (const item of page.entries) {
					const file = row(item);
					if (
						file[".tag"] !== "file" ||
						typeof file.name !== "string" ||
						!formats.test(file.name) ||
						file.is_downloadable === false ||
						file.size === 0
					)
						continue;
					if (out.length >= 5000) throw unavailable();
					out.push(recording(grant, file));
				}
				if (!page.has_more) return out.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
				cursor = field(page.cursor);
				if (seen.has(cursor)) throw unavailable();
				seen.add(cursor);
			}
			throw unavailable();
		});
	}
	async function read(grant: Connection, key: string, start: number, count: number, signal: AbortSignal) {
		const [, , size, selected] = JSON.parse(key);
		// Address by path, not rev: a moved file must not follow a selection outside its folder.
		if (!path(selected).startsWith(`${grant.path}/`)) throw unavailable();
		const arg = JSON.stringify({ path: selected }).replace(
			/[^\x20-\x7e]/g,
			(c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
		);
		if (
			!Number.isSafeInteger(start) ||
			start < 0 ||
			!Number.isSafeInteger(count) ||
			count < 1 ||
			count > 256 * 1024 ||
			!Number.isSafeInteger(size) ||
			start > size - count
		)
			throw unavailable();
		const end = start + count - 1;
		return verified(grant, signal, (access) =>
			request(
				"https://content.dropboxapi.com/2/files/download",
				{
					method: "GET",
					headers: {
						Authorization: `Bearer ${access.value}`,
						"Dropbox-API-Arg": arg,
						Range: `bytes=${start}-${end}`,
					},
				},
				signal,
				async (response) => {
					const headers = response.headers;
					if (
						response.status !== 206 ||
						headers.get("Content-Range") !== `bytes ${start}-${end}/${size}` ||
						recording(grant, row(JSON.parse(headers.get("Dropbox-API-Result") || "null"))).key !== key
					)
						throw unavailable();
					const data = await bytes(response, count, signal);
					if (data.length !== count) throw unavailable();
					return new Uint8Array(data);
				},
			),
		);
	}
	return { connect, tracks, read, forget: (library: string) => cached.delete(library) };
}
