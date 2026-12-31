import type { Track } from "./provider.ts";
import type { Queue } from "./queue.ts";

const identities = new WeakMap<Track, string>();
export function identify(track: Track, key: string) {
	identities.set(track, key);
}
export type SavedQueue = { items: string[]; cue: number; seconds: number; seekDuration?: number; resume?: string };
export function snapshot(queue: Queue, seconds: number): SavedQueue {
	const items = queue.entries.map((t) => {
		const key = identities.get(t);
		if (!key) throw Error("Unknown track");
		return key;
	});
	return {
		items,
		cue: queue.current,
		seconds: queue.current < 0 || !Number.isFinite(seconds) ? 0 : Math.max(0, Math.floor(seconds)),
	};
}
export function restoreQueue(saved: SavedQueue, tracks: readonly Track[]) {
	if (
		!Array.isArray(saved?.items) ||
		saved.items.length > 1000 ||
		!Number.isInteger(saved.cue) ||
		saved.cue < -1 ||
		saved.cue >= saved.items.length ||
		!Number.isSafeInteger(saved.seconds) ||
		saved.seconds < 0
	)
		throw Error("Invalid queue");
	const available = new Map<string, Track | undefined>();
	for (const track of tracks) {
		const key = identities.get(track);
		if (key) available.set(key, available.has(key) ? undefined : track);
	}
	const entries: Track[] = [];
	let cue = -1;
	for (const [index, key] of saved.items.entries()) {
		if (typeof key !== "string" || key.length > 512) throw Error("Invalid identity");
		const track = available.get(key);
		if (!track) continue;
		if (index === saved.cue) cue = entries.length;
		entries.push(track);
	}
	return { entries, cue, seconds: cue < 0 ? 0 : saved.seconds, missing: saved.items.length - entries.length };
}
export type QueueStore = { initial?: SavedQueue; write: (next: SavedQueue) => Promise<boolean> };
export class QueueJournal {
	#bound?: { identity: string; duration: number };
	#savedDuration?: number;
	observe(track: Track, duration: number) {
		const identity = identities.get(track);
		if (!identity || !Number.isFinite(duration) || duration <= 0) this.#bound = undefined;
		else if (this.#bound?.identity !== identity || this.#bound.duration !== duration)
			this.#bound = { identity, duration };
	}
	duration(queue: Queue) {
		return this.#bound && queue.track && this.#bound.identity === identities.get(queue.track)
			? this.#bound.duration
			: undefined;
	}
	#resume?: string;
	resume(queue: Queue) {
		return !this.#failed && this.#revision === queue.revision ? this.#resume : undefined;
	}
	#revision: number;
	#seconds: number;
	#store: QueueStore;
	#notify: (message: string, warning?: boolean) => void;
	#next?: SavedQueue;
	#writing = false;
	#failed = false;
	constructor(store: QueueStore, queue: Queue, seconds: number, notify: (message: string, warning?: boolean) => void) {
		this.#store = store;
		this.#resume = store.initial?.resume;
		if (queue.track && store.initial?.seekDuration) {
			this.observe(queue.track, store.initial.seekDuration);
			this.#savedDuration = this.duration(queue);
		}
		this.#revision = queue.revision;
		this.#seconds = seconds;
		this.#notify = notify;
	}
	#timer?: ReturnType<typeof setTimeout>;
	#latest = 0;
	#due = 0;
	progress(queue: Queue, seconds: number) {
		if (this.#failed) return;
		if (this.#revision !== queue.revision) return this.checkpoint(queue, seconds);
		this.#latest = seconds;
		if (this.#timer !== undefined) return;
		const delay = this.#due - performance.now();
		const commit = () => {
			this.#timer = undefined;
			if (queue.revision !== this.#revision) return;
			this.checkpoint(queue, this.#latest);
			this.#due = performance.now() + 1000;
		};
		if (delay <= 0) commit();
		else this.#timer = setTimeout(commit, delay);
	}
	checkpoint(queue: Queue, seconds: number, force = false) {
		clearTimeout(this.#timer);
		this.#timer = undefined;
		this.#due = 0;
		if (this.#failed) return;
		const time = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
		const duration = this.duration(queue);
		// Piggyback new bounds on regular writes. Never keep a known stale bound on disk.
		const stale = this.#savedDuration !== undefined && duration !== this.#savedDuration;
		if (!force && !stale && queue.revision === this.#revision && time === this.#seconds) return;
		this.#savedDuration = duration;
		if (queue.revision !== this.#revision || !this.#resume) this.#resume = crypto.randomUUID();
		this.#revision = queue.revision;
		this.#seconds = time;
		try {
			this.#next = snapshot(queue, time);
			if (duration) this.#next.seekDuration = duration;
			if (queue.track) this.#next.resume = this.#resume;
		} catch {
			this.#next = undefined;
			this.#failed = true;
			this.#notify("Cannot save tracks without stable identities.", true);
			return;
		}
		this.#notify("Saving queue…");
		if (!this.#writing) void this.#flush();
	}
	async #flush() {
		this.#writing = true;
		try {
			while (this.#next) {
				const value = this.#next;
				this.#next = undefined;
				if (!(await this.#store.write(value))) {
					this.#failed = true;
					this.#notify(
						"Queue changed in another tab. Changes here are not saved. Reload to use the latest queue.",
						true,
					);
					return;
				}
				if (!this.#next && !this.#failed)
					this.#notify(value.items.length ? "Queue saved in this browser." : "Saved queue cleared.");
			}
		} catch {
			this.#failed = true;
			this.#notify("Could not save queue. Check browser storage.", true);
		} finally {
			this.#writing = false;
		}
	}
}
