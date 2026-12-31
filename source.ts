import type { Item, MediaFile } from "./driver-contract.ts";
import { limit, selectedFiles, trackMime } from "./local.ts";
import { textLabel } from "./metadata.ts";
import type { RangeFile, ServerTrack, Track } from "./provider.ts";

function lazyBlob(track: ServerTrack, lifetime: AbortSignal, mime: string) {
	let pending: { blob: Promise<Blob>; cancel: AbortController; waiters: number } | undefined;
	lifetime.addEventListener(
		"abort",
		() => {
			pending = undefined;
		},
		{ once: true },
	);
	async function file(stop: AbortSignal) {
		stop.throwIfAborted();
		lifetime.throwIfAborted();
		if (!pending) {
			const cancel = new AbortController();
			const blob = track.load(AbortSignal.any([lifetime, cancel.signal])).then((data) => {
				if (!(data instanceof Blob) || !data.size || data.size > limit) throw Error("Invalid media response");
				return data.type.startsWith("audio/") ? data : data.slice(0, data.size, mime);
			});
			pending = { blob, cancel, waiters: 0 };
		}
		const task = pending;
		task.waiters++;
		const aborted = Promise.withResolvers<never>();
		const signal = AbortSignal.any([lifetime, stop]);
		const abort = () => aborted.reject(signal.reason);
		signal.addEventListener("abort", abort, { once: true });
		try {
			const blob = await Promise.race([task.blob, aborted.promise]);
			signal.throwIfAborted();
			return blob;
		} catch (error) {
			if (task.waiters === 1 && pending === task) {
				pending = undefined;
				task.cancel.abort();
			}
			throw error;
		} finally {
			task.waiters--;
			signal.removeEventListener("abort", abort);
		}
	}
	return {
		size: 0,
		blob: file,
		async length(stop: AbortSignal) {
			return (await file(stop)).size;
		},
		async read(start: number, count: number, stop: AbortSignal) {
			const blob = await file(stop);
			return new Uint8Array(await blob.slice(start, start + count).arrayBuffer());
		},
	};
}

export type ReadAccess = { signal(): AbortSignal; playing(id: string): boolean };

export function source(track: Track, permission?: ReadAccess) {
	const access = new AbortController();
	const mime = trackMime(track) ?? "audio/mpeg";
	const stream = track.file ? undefined : track.stream?.();
	const file: Omit<MediaFile, "mime" | "read"> & RangeFile =
		track.file ?? stream ?? lazyBlob(track, access.signal, mime);
	const local = selectedFiles.get(track);
	const available = () => !access.signal.aborted && !permission?.signal().aborted;
	const authorize = (signal: AbortSignal) => {
		const stop = AbortSignal.any([signal, access.signal, permission?.signal() ?? access.signal]);
		stop.throwIfAborted();
		return stop;
	};
	const blob = local
		? (signal: AbortSignal) => {
				authorize(signal);
				return local.slice(0, local.size, mime);
			}
		: file.blob && ((signal: AbortSignal) => file.blob!(authorize(signal)));
	const item: Item = {
		id: crypto.randomUUID(),
		title: textLabel(track.title) ?? textLabel(track.filename) ?? "Music",
		artist: textLabel(track.artist),
		album: textLabel(track.album),
		size: file.size,
		mime,
		...(blob ? { blob } : { rangeOnly: true }),
		available,
		...(file.length ? { length: async (signal: AbortSignal) => file.length!(authorize(signal)) } : {}),
		async read(start, count, signal, purpose) {
			const stop = authorize(signal);
			if (
				!Number.isSafeInteger(start) ||
				start < 0 ||
				!Number.isSafeInteger(count) ||
				count <= 0 ||
				count > 256 * 1024 ||
				!Number.isSafeInteger(start + count) ||
				(file.size > 0 && start + count > file.size)
			)
				throw Error("Invalid range");
			const active =
				permission && (purpose === "current" || purpose === "prefetch")
					? () => permission.playing(item.id)
					: undefined;
			const bytes = await file.read(start, count, stop, purpose, active);
			stop.throwIfAborted();
			if (bytes.byteLength !== count) throw Error("Short read");
			return bytes;
		},
	};
	const revision = file.privateRevision?.();
	if (revision && permission) {
		item.windowLease = () => ({
			signal: AbortSignal.any([revision, access.signal, permission.signal()]),
			active: () => permission.playing(item.id),
		});
	}
	if (!track.file && stream) {
		item.rangeOnly = (track.bytes ?? 0) > limit;
		item.resolve = async (signal, route, accepts) => {
			const stop = authorize(signal);
			const result = await stream.resolve(stop, route, accepts);
			stop.throwIfAborted();
			return result;
		};
	}
	return { item, close: () => access.abort() };
}
