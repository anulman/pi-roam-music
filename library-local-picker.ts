import { PAGE_SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { type LocalDemand, type LocalEntry, localLimit, validRange } from "./library-local.ts";
import { textLabel } from "./metadata.ts";

export async function selectFolder(files: readonly File[]) {
	const selected = new Map<string, File>();
	const entries: LocalEntry[] = [];
	const manifest = new Map<string, string>();
	let root: string | undefined;
	for (const file of files) {
		const path = file.webkitRelativePath;
		const parts = path.split("/");
		if (
			parts.length < 2 ||
			path.length > 1024 ||
			parts.at(-1) !== file.name ||
			/[\\:\p{Cc}\p{Cf}]/u.test(path) ||
			parts.some((p) => !p || p === "." || p === "..") ||
			(root && root !== parts[0])
		)
			throw Error("Choose one folder without ambiguous paths.");
		root = parts[0];
		const type = file.name.split(".").pop()?.toLowerCase();
		if (
			!file.name.includes(".") ||
			(type !== "wav" && type !== "flac" && type !== "mp3" && type !== "m4a") ||
			parts.some((p) => p.startsWith(".")) ||
			!Number.isSafeInteger(file.size) ||
			file.size <= 0
		)
			continue;
		if (entries.length >= localLimit)
			throw Error(`Choose a smaller folder (up to ${localLimit} supported recordings).`);
		if (manifest.has(path) || !Number.isSafeInteger(file.lastModified)) throw Error("File identity unavailable.");
		manifest.set(path, JSON.stringify([path, file.size, file.lastModified]));
		const key = crypto.randomUUID();
		const title = textLabel(file.name.slice(0, -type.length - 1)) || "Untitled";
		entries.push({ key, title, type, size: file.size });
		selected.set(key, file);
	}
	if (!entries.length) throw Error("No supported recordings found.");
	const bytes = new TextEncoder().encode(JSON.stringify([...manifest.values()].sort()));
	const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
	return { root, selected, entries, manifest: Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("") };
}

export class FileLost extends Error {}
export async function uploadPage(selected: ReadonlyMap<string, File>, page: LocalDemand, signal: AbortSignal) {
	signal.throwIfAborted();
	const { key, start, count, request } = page;
	const file = selected.get(key);
	if (!file || !validRange(file.size, start, count) || !/^[a-f0-9-]{36}$/.test(request)) throw Error("Invalid page");
	let bytes: ArrayBuffer;
	try {
		bytes = await file.slice(start, start + count).arrayBuffer();
		if (bytes.byteLength !== count) throw Error();
	} catch {
		throw new FileLost();
	}
	signal.throwIfAborted();
	const token = sessionStorage.getItem(PAGE_SIGN_IN_STORAGE);
	if (!token) throw Error("Local source unavailable");
	const response = await fetch(new URL(`/x/anulman.music/library-local/${request}`, location.origin), {
		method: "PUT",
		body: bytes,
		headers: { authorization: `Bearer ${token}` },
		mode: "same-origin",
		credentials: "omit",
		redirect: "error",
		referrerPolicy: "no-referrer",
		cache: "no-store",
		signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
	});
	if (!response.ok) throw Error("Local read refused");
}
