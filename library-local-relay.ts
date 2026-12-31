import { type LocalDemand, type LocalEntry, localSlots, validRange } from "./library-local.ts";
import { textLabel } from "./metadata.ts";

type Source = {
	owner: string;
	signIn: string;
	entries: LocalEntry[];
	valid: () => boolean;
	notify: (demand: LocalDemand[]) => void;
	close: () => void;
};
type Read = {
	source: Source;
	page: LocalDemand;
	uploading: boolean;
	valid: () => boolean;
	finish: (bytes?: Uint8Array) => boolean;
	ended: Promise<false>;
};
function unavailable() {
	return Error("Local source unavailable");
}
export function validEntries(entries: LocalEntry[]) {
	return (
		new Set(entries.map((e) => e.key)).size === entries.length && entries.every((e) => textLabel(e.title) === e.title)
	);
}

export class LocalRelay {
	readonly sources = new Map<string, Source>();
	readonly pending = new Map<string, Read>();
	#uploading = 0;
	close(id: string) {
		const source = this.sources.get(id);
		if (!source) return;
		this.sources.delete(id);
		for (const read of this.pending.values()) if (read.source === source) read.finish();
		source.close();
	}
	online(id: string) {
		return this.sources.get(id)?.valid() ?? false;
	}
	async tracks(id: string, signal: AbortSignal) {
		signal.throwIfAborted();
		const source = this.sources.get(id);
		if (!source?.valid()) throw unavailable();
		return source.entries;
	}
	#pages(source: Source) {
		return [...this.pending.values()].filter((read) => read.source === source).map((read) => read.page);
	}
	async read(id: string, key: string, start: number, count: number, signal: AbortSignal) {
		signal.throwIfAborted();
		const source = this.sources.get(id);
		const file = source?.entries.find((e) => e.key === key);
		if (
			!source?.valid() ||
			!file ||
			!validRange(file.size, start, count) ||
			this.pending.size >= 32 ||
			this.#pages(source).length >= localSlots
		)
			throw unavailable();
		const request = crypto.randomUUID();
		const result = Promise.withResolvers<Uint8Array>();
		const ended = Promise.withResolvers<false>();
		const deadline = performance.now() + 15000;
		const valid = () =>
			this.pending.has(request) &&
			!signal.aborted &&
			performance.now() < deadline &&
			this.sources.get(id) === source &&
			source.valid();
		const abort = () => finish();
		const timer = setTimeout(abort, 15000);
		const finish = (bytes?: Uint8Array) => {
			const ok = !!bytes && bytes.length === count && valid();
			if (!this.pending.delete(request)) return false;
			clearTimeout(timer);
			signal.removeEventListener("abort", abort);
			ended.resolve(false);
			if (ok) result.resolve(bytes);
			else result.reject(unavailable());
			if (this.sources.has(id)) source.notify(this.#pages(source));
			return ok;
		};
		this.pending.set(request, {
			page: { request, key, start, count },
			source,
			valid,
			finish,
			ended: ended.promise,
			uploading: false,
		});
		signal.addEventListener("abort", abort, { once: true });
		source.notify(this.#pages(source));
		return result.promise;
	}
	async upload(
		owner: string,
		signIn: string,
		request: string,
		length: string | null,
		body: (limit: number) => AsyncIterable<Uint8Array>,
		signal: AbortSignal,
	) {
		const read = this.pending.get(request);
		if (
			!read ||
			read.uploading ||
			this.#uploading >= 32 ||
			signal.aborted ||
			owner !== read.source.owner ||
			signIn !== read.source.signIn ||
			!read.valid() ||
			length !== String(read.page.count)
		)
			return false;
		read.uploading = true;
		this.#uploading++;
		let bytes: Uint8Array | undefined = new Uint8Array(read.page.count);
		const abort = () => read.finish();
		signal.addEventListener("abort", abort, { once: true });
		const consume = async () => {
			let offset = 0;
			for await (const chunk of body(read.page.count)) {
				if (!bytes || !read.valid() || chunk.length > bytes.length - offset) return false;
				bytes.set(chunk, offset);
				offset += chunk.length;
			}
			return !!bytes && bytes.length === offset;
		};
		try {
			return (await Promise.race([consume(), read.ended])) && read.finish(bytes);
		} catch {
			return false;
		} finally {
			bytes = undefined;
			this.#uploading--;
			signal.removeEventListener("abort", abort);
			read.finish();
		}
	}
}
