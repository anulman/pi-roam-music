import { PAGE_SIGN_IN_STORAGE, type PersonId } from "@earendil-works/pi-roam/v1";
import { PageConnection, useAction, useHeld, useMe, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect, useSyncExternalStore } from "react";
import { type Entry, Libraries } from "./library-contract.ts";
import type { Player } from "./player.ts";
import type { Library, Track } from "./provider.ts";
import { readRange, streamMime } from "./relay.ts";

const tab = crypto.randomUUID();
const closed = new Set<(catalog: string) => void>();
function recording(entry: Entry, catalog: string, lifetime: AbortSignal): Track {
	const { id, size, type } = entry;
	return {
		...entry,
		file: {
			size,
			mime: streamMime(type),
			async read(start, count, cancel) {
				const signal = AbortSignal.any([lifetime, cancel, AbortSignal.timeout(30000)]);
				signal.throwIfAborted();
				const token = sessionStorage.getItem(PAGE_SIGN_IN_STORAGE);
				if (
					!token ||
					!Number.isSafeInteger(start) ||
					!Number.isSafeInteger(count) ||
					start < 0 ||
					count < 1 ||
					count > 256 * 1024 ||
					start > size - count
				)
					throw Error("Recording unavailable");
				const response = await fetch(`/x/anulman.music/library/${catalog}/${id}`, {
					method: "GET",
					headers: { authorization: `Bearer ${token}`, Range: `bytes=${start}-${start + count - 1}` },
					mode: "same-origin",
					credentials: "omit",
					redirect: "error",
					referrerPolicy: "no-referrer",
					cache: "no-store",
					signal,
				});
				return readRange(response, id, size, start, count, signal);
			},
		},
	};
}

export function useLibraries(watch = false) {
	const me = useMe();
	const connected = useRegistry(PageConnection) === "connected";
	const state = useHeld(Libraries, connected && me?.kind === "person" ? { tab } : undefined, ["libraries"]);
	const ready = state.kind === "ready";
	const libraries = ready ? state.held.data.libraries : [];
	const remote = ready ? state.held.plain : undefined;
	const { overlap } = useAction(remote);
	useLayoutEffect(() => {
		if (!watch || !remote) return;
		const close = (catalog: string) => {
			void overlap((ctx) => remote.retire({ catalog }, ctx));
		};
		closed.add(close);
		return () => {
			closed.delete(close);
		};
	}, [watch, remote, overlap]);
	const find = (id: string) => libraries.find((item) => item.id === id);
	return {
		ready,
		libraries,
		async grant(id: string, person: string, allow: boolean) {
			const item = find(id);
			if (!item?.grants || !remote) return false;
			const r = await overlap((ctx) =>
				remote.grant({ id, person: person as PersonId, allow, guard: item.guard }, ctx),
			);
			return r.kind === "done" && r.value;
		},
		async remove(id: string) {
			const item = find(id);
			if (!item?.grants || !remote) return false;
			const r = await overlap((ctx) => remote.remove({ id, guard: item.guard }, ctx));
			return r.kind === "done" && r.value;
		},
		async open(id: string): Promise<Library | undefined> {
			const item = find(id);
			if (!remote || !item?.online) return;
			const epoch = item.epoch;
			const r = await overlap(async (ctx) => {
				const tracks: Track[] = [];
				const lifetime = new AbortController();
				let catalog: string | undefined;
				for (;;) {
					const page = await remote.browse(
						{ id, epoch, offset: tracks.length, ...(catalog ? { catalog } : {}) },
						ctx,
					);
					if (!page || !page.items.length) return;
					catalog = page.catalog;
					for (const entry of page.items) tracks.push(recording(entry, page.catalog, lifetime.signal));
					if (tracks.length === page.total)
						return {
							named: id,
							guard: epoch,
							name: item.name,
							ranges: true,
							tracks,
							dispose: () => {
								lifetime.abort();
								for (const notify of closed) notify(page.catalog);
							},
						};
				}
			});
			if (r.kind === "done") return r.value;
		},
	};
}

// Keep the same page-scoped hold when Settings closes. A revoked/reissued grant never resumes old bytes.
export function LibraryWatch({ player }: { player: Player }) {
	const { libraries, ready } = useLibraries(true);
	useSyncExternalStore(player.subscribe, player.snapshot);
	const source = player.library;
	useLayoutEffect(() => {
		if (
			source?.named &&
			player.library === source &&
			(!ready || !libraries.some((item) => item.online && item.id === source.named && item.epoch === source.guard))
		)
			player.disconnect();
	}, [player, source, libraries, ready]);
	return null;
}
