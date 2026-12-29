import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import { useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { createContext, useLayoutEffect, useSyncExternalStore } from "react";
import type { Player } from "../../player.ts";
import { remembered } from "../../plugin.ts";
import type { Library } from "../../provider.ts";
import { DropboxError, Expired, type Grant, restoreDropbox } from "./dropbox.ts";
import { openQueue } from "./queue-store.ts";
import { encryptGrant, eraseKey, readGrant } from "./vault.ts";

export class Memory {
	person = "";
	value = "";
	key = "";
	needsCode = false;
	message = "";
	loading?: AbortController;
	writing = false;
	epoch = 0;
	#version = 0;
	#subscriptions = new Set<() => void>();
	readonly player: Player;
	constructor(player: Player) {
		this.player = player;
	}
	subscribe = (notify: () => void) => {
		this.#subscriptions.add(notify);
		return () => {
			this.#subscriptions.delete(notify);
		};
	};
	snapshot = () => this.#version;
	update(message = "") {
		this.message = message;
		this.#version++;
		for (const notify of this.#subscriptions) notify();
	}
	stop() {
		if (this.loading) this.player.cancelRestore(this.loading.signal);
		this.loading?.abort();
		this.loading = undefined;
	}
	reset() {
		this.epoch++;
		this.stop();
		this.person = "";
		this.key = "";
		this.needsCode = false;
		this.value = "";
		this.update();
	}
	observe(person: string, saved: string) {
		if (this.person !== person) {
			this.reset();
			this.person = person;
		}
		if (this.writing || saved === this.value) return;
		this.stop();
		if (this.player.library?.remembered) this.player.disconnect();
		this.epoch++;
		this.value = saved;
		this.key = "";
		this.needsCode = false;
		this.update();
		if (saved && !this.player.library) void this.restore();
	}
	async connect(source: Library, generation: number, signal?: AbortSignal) {
		const { person, value, epoch } = this;
		const store = source.remembered ? await openQueue(person, value).catch(() => undefined) : undefined;
		if (signal?.aborted || this.person !== person || this.epoch !== epoch || this.value !== value) {
			source.dispose?.();
			return;
		}
		this.player.connect(person, source, generation, store, signal);
	}
	restore = async () => {
		if (this.loading || !this.value || this.player.library || this.writing) return;
		const task = new AbortController();
		this.loading = task;
		this.player.beginRestore(this.person, task.signal);
		const generation = this.player.generation;
		this.update("Restoring Dropbox…");
		try {
			const grant = await readGrant(this.person, this.value);
			if (task.signal.aborted) return;
			this.key = grant.appKey;
			this.needsCode = !grant.refresh;
			if (!grant.refresh) {
				this.update("App key saved. Choose Dropbox, check Remember and request a fresh code.");
				return;
			}
			const lib = await restoreDropbox(grant, task.signal);
			if (task.signal.aborted) return lib.dispose?.();
			await this.connect(lib, generation, task.signal);
			this.update();
		} catch (error) {
			if (!task.signal.aborted && error instanceof Expired) this.needsCode = true;
			if (!task.signal.aborted)
				this.update(
					error instanceof Expired
						? "Dropbox authorization expired. Choose Dropbox to authorize again."
						: error instanceof DropboxError
							? error.message
							: "Dropbox is saved in another browser or the device key is missing. Authorize here to replace it.",
				);
		} finally {
			this.player.cancelRestore(task.signal);
			if (this.loading === task) {
				this.loading = undefined;
				this.update(this.message);
			}
		}
	};
}

export function useMemory(memory: Memory, person: string) {
	const epoch = memory.epoch;
	const [, set] = usePreference(remembered);
	const hold = useHeld(MyPreferences, { key: remembered.name }, ["current"]);
	const saved = hold.kind === "ready" ? readPreferenceValue(remembered, hold.held.data.current) : undefined;
	const action = useAction();
	useSyncExternalStore(memory.subscribe, memory.snapshot);
	useLayoutEffect(() => {
		const check = () => {
			if (saved !== undefined) memory.observe(person, saved);
		};
		check();
		window.addEventListener("pageshow", check);
		return () => window.removeEventListener("pageshow", check);
	}, [person, memory, saved]);
	async function write(value: string, signal: AbortSignal) {
		if (memory.epoch !== epoch || memory.person !== person || memory.writing || signal.aborted)
			throw Error("Canceled");
		const previous = memory.value;
		memory.writing = true;
		memory.stop();
		memory.update();
		try {
			const result = await action.run((ctx) => set(value, ctx));
			if (result.kind !== "done") throw Error("Save failed");
			if (previous && previous !== value) await eraseKey(previous).catch(() => {});
			if (memory.person === person) {
				memory.value = value;
				if (!value) {
					memory.key = "";
					memory.needsCode = false;
					memory.epoch++;
				}
			}
		} finally {
			memory.writing = false;
			memory.update();
		}
	}
	async function save(grant: Grant, signal: AbortSignal) {
		const record = await encryptGrant(person, grant);
		try {
			await write(record, signal);
			if (memory.person === person) {
				memory.key = grant.appKey;
				memory.needsCode = !grant.refresh;
				memory.update(grant.refresh ? "" : "App key saved. Complete authorization to remember the connection.");
			}
			return record;
		} catch (error) {
			await eraseKey(record).catch(() => {});
			throw error;
		}
	}
	async function forget() {
		if (memory.player.library?.remembered) memory.player.disconnect();
		try {
			await write("", new AbortController().signal);
		} catch {
			memory.update("Could not forget Dropbox. Check Pi and try again.");
		}
	}
	return { memory, save, forget };
}
export const RememberContext = createContext<ReturnType<typeof useMemory> | null>(null);
