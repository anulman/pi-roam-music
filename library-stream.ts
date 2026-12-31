import { type Context, type Ctx, checkValue, PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import type { HttpRequest, HttpResponse } from "@earendil-works/pi-roam/v1/server";
import type { LibraryBackend } from "./library-backend.ts";
import type { CatalogPage, Entry } from "./library-contract.ts";
import { textLabel } from "./metadata.ts";

const headers = { "Cache-Control": "private, no-store" };
const deny = (status = 403): HttpResponse => ({ kind: "error", status, headers });
type Viewer = { person: string; signIn: string; id: string; epoch: string; valid: () => boolean };
function label(value: string | undefined) {
	const text = textLabel(value);
	return text && !/[\\/]/.test(text) ? text : undefined;
}

export class Catalog {
	readonly catalog = crypto.randomUUID();
	readonly source: LibraryBackend;
	readonly viewer: Viewer;
	readonly lifetime = new AbortController();
	readonly #keys = new Map<string, { size: number; key: string }>();
	readonly #items: Entry[] = [];
	#running = 0;
	constructor(source: LibraryBackend, viewer: Viewer) {
		this.source = source;
		this.viewer = viewer;
	}
	close() {
		this.lifetime.abort();
		this.#keys.clear();
		this.#items.length = 0;
	}
	valid() {
		return !this.lifetime.signal.aborted && this.viewer.valid();
	}
	async load(ctx: Context) {
		const signal = AbortSignal.any([
			this.lifetime.signal,
			AbortSignal.timeout(90000),
			...(ctx.abortSignal ? [ctx.abortSignal] : []),
		]);
		const tracks = await this.source.tracks(this.viewer.id, signal, ctx);
		if (!this.valid() || signal.aborted || !tracks.length || tracks.length > 10000) return false;
		let bytes = 0;
		for (const { key, size, type, title, artist, album } of tracks) {
			if (
				!key ||
				key.length > 4096 ||
				!Number.isSafeInteger(size) ||
				size < 1 ||
				!["wav", "flac", "mp3", "m4a"].includes(type)
			)
				return false;
			const id = crypto.randomUUID();
			const item = {
				id,
				type,
				size,
				title: label(title) ?? "Untitled",
				...(label(artist) ? { artist: label(artist) } : {}),
				...(label(album) ? { album: label(album) } : {}),
			};
			bytes += key.length + item.title.length + (item.artist?.length ?? 0) + (item.album?.length ?? 0);
			if (bytes > 8 * 1024 * 1024) return false;
			this.#items.push(item);
			this.#keys.set(id, { key, size });
		}
		return true;
	}
	page(offset: number): CatalogPage | null {
		if (!this.valid() || offset < 0 || offset >= this.#items.length) return null;
		return { catalog: this.catalog, total: this.#items.length, items: this.#items.slice(offset, offset + 100) };
	}
	async handle(request: HttpRequest, ctx: Ctx): Promise<HttpResponse> {
		if (checkValue(PiRoamPrincipal, ctx.principal) !== undefined) return deny();
		const who = ctx.principal as PiRoamPrincipal;
		const { viewer } = this;
		if (
			who.kind !== "person" ||
			who.person !== viewer.person ||
			who.signIn !== viewer.signIn ||
			!ctx.abortSignal ||
			ctx.abortSignal.aborted ||
			request.query.size ||
			!request.headers.has("authorization") ||
			request.method !== "GET" ||
			!this.valid()
		)
			return deny();
		const track = this.#keys.get(request.params.track);
		if (!track) return deny();
		const range = /^bytes=(\d{1,16})-(\d{1,16})$/.exec(request.headers.get("range") ?? "");
		if (!range) return deny(416);
		const start = Number(range[1]),
			end = Number(range[2]),
			count = end - start + 1;
		if (end >= track.size || count <= 0 || count > 256 * 1024) return deny(416);
		if (this.#running >= 4) return deny(429);
		const signal = AbortSignal.any([this.lifetime.signal, ctx.abortSignal, AbortSignal.timeout(30000)]);
		const valid = () => !signal.aborted && this.valid();
		this.#running++;
		try {
			const data = await this.source.read(viewer.id, track.key, start, count, signal, ctx);
			if (!valid() || data.byteLength !== count) return deny();
			return {
				kind: "bytes",
				size: track.size,
				mime: "application/octet-stream",
				headers: { ...headers, ETag: `"${request.params.track}"` },
				ranges: true,
				async read(at, length) {
					if (!valid() || at !== start || length !== count) throw Error("Recording unavailable");
					return data;
				},
			};
		} catch {
			return deny();
		} finally {
			this.#running--;
		}
	}
}
