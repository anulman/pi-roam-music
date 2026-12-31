import { PAGE_SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { type Demand, type JukeShare, type JukeView, sharePage, type Transfer } from "./commands/jukebox.ts";
import type { Track } from "./provider.ts";

export type Ticket = (request: Transfer) => Promise<string>;
const pathPattern = /^\/x\/anulman\.music\/share\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export async function transfer(
	ticket: Ticket,
	id: string,
	start: number,
	count: number,
	signal: AbortSignal,
	body?: Blob | ArrayBuffer,
	request?: string,
) {
	signal.throwIfAborted();
	const path = await ticket({ id, start, count, write: !!body, ...(request ? { request } : {}) });
	signal.throwIfAborted();
	if (!pathPattern.test(path)) throw Error("Recording unavailable");
	const url = new URL(path, location.origin);
	const token = sessionStorage.getItem(PAGE_SIGN_IN_STORAGE);
	if (!token) throw Error("Sign in again");
	const end = start + count - 1;
	const headers = new Headers({ authorization: `Bearer ${token}` });
	if (!body) headers.set("Range", `bytes=${start}-${end}`);
	return fetch(url, {
		method: body ? "PUT" : "GET",
		body,
		headers,
		mode: "same-origin",
		credentials: "omit",
		redirect: "error",
		referrerPolicy: "no-referrer",
		cache: "no-store",
		signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
	});
}
export function offered(view: JukeView) {
	const row = view.queue[view.index],
		share = view.share;
	return share && row && share.key === row.key && share.insertedAt === row.insertedAt ? share : undefined;
}
export const waveMime = "audio/wav; codecs=1";
export function streamMime(type: string) {
	switch (type) {
		case "flac":
		case "audio/flac":
		case "audio/x-flac":
			return "audio/flac";
		case "wav":
		case "audio/wav":
		case "audio/wave":
		case "audio/x-wav":
			return waveMime;
	}
}
export function relayTrack(share: JukeShare, title: string, ticket: Ticket): Track {
	const { id, size, type } = share;
	const read = async (start: number, count: number, signal: AbortSignal) => {
		if (
			!Number.isSafeInteger(start) ||
			!Number.isSafeInteger(count) ||
			start < 0 ||
			count <= 0 ||
			count > sharePage ||
			start > size - count
		)
			throw Error("Invalid recording range");
		const response = await transfer(ticket, id, start, count, signal);
		return readRange(response, id, size, start, count, signal);
	};
	return { id, title, type, file: { size, read, mime: streamMime(type) } };
}

export class Relay {
	readonly track: Track;
	ticket?: Ticket;
	constructor(share: JukeShare, title: string) {
		this.track = relayTrack(share, title, async (request) => this.ticket?.(request) ?? "");
	}
	matches(view: JukeView) {
		return offered(view)?.id === this.track.id;
	}
}

export async function sendPage(file: File, page: Demand, ticket: Ticket, signal: AbortSignal) {
	const { id, start, count, request } = page;
	signal.throwIfAborted();
	if (
		!Number.isSafeInteger(start) ||
		start < 0 ||
		start % sharePage !== 0 ||
		count !== Math.min(sharePage, file.size - start) ||
		count <= 0
	)
		throw Error("Invalid page");
	let bytes: ArrayBuffer;
	try {
		bytes = await file.slice(start, start + count).arrayBuffer();
		if (bytes.byteLength !== count) throw Error("Short read");
	} catch {
		signal.throwIfAborted();
		throw new FileLost();
	}
	const response = await transfer(ticket, id, start, count, signal, bytes, request);
	if (!response.ok) throw Error("Page unavailable");
}

class FileLost extends Error {}

export class Sender {
	readonly #file: File;
	readonly #grant: AbortSignal;
	readonly #jobs = new Map<string, AbortController>();
	#running = 0;
	#resume?: () => void;
	constructor(file: File, grant: AbortSignal) {
		this.#file = file;
		this.#grant = grant;
	}
	close() {
		this.#resume = undefined;
		for (const job of this.#jobs.values()) job.abort();
		this.#jobs.clear();
	}
	serve(id: string, demand: readonly Demand[], ticket: Ticket, failed: (lost: boolean) => void) {
		for (const [key, job] of this.#jobs) {
			if (!demand.some((page) => page.request === key && page.id === id)) {
				job.abort();
				this.#jobs.delete(key);
			}
		}
		this.#resume = () => {
			if (this.#grant.aborted) return;
			for (const page of demand) {
				if (this.#running >= 4) break;
				if (page.id !== id || this.#jobs.has(page.request)) continue;
				const controller = new AbortController();
				this.#jobs.set(page.request, controller);
				const signal = AbortSignal.any([controller.signal, this.#grant]);
				this.#running++;
				void sendPage(this.#file, page, ticket, signal)
					.catch((error) => {
						if (signal.aborted) return;
						const lost = error instanceof FileLost;
						if (lost) this.close();
						failed(lost);
					})
					.finally(() => {
						this.#running--;
						this.#resume?.();
					});
			}
		};
		this.#resume();
	}
}

export async function readRange(
	response: Response,
	id: string,
	size: number,
	start: number,
	count: number,
	signal: AbortSignal,
) {
	const h = response.headers;
	if (
		response.status !== 206 ||
		h.get("ETag") !== `"${id}"` ||
		h.get("Content-Range") !== `bytes ${start}-${start + count - 1}/${size}` ||
		(h.has("Content-Length") && Number(h.get("Content-Length")) !== count) ||
		(h.get("Content-Encoding") ?? "identity") !== "identity"
	) {
		await response.body?.cancel();
		throw Error("Recording unavailable");
	}
	const reader = response.body?.getReader();
	if (!reader) throw Error("Missing recording");
	const bytes = new Uint8Array(count);
	let offset = 0;
	for (;;) {
		const { value, done } = await reader.read();
		if (done) break;
		if (value.length > count - offset) {
			await reader.cancel();
			throw Error("Invalid recording length");
		}
		bytes.set(value, offset);
		offset += value.length;
	}
	signal.throwIfAborted();
	if (offset !== count) throw Error("Incomplete recording");
	return bytes;
}
