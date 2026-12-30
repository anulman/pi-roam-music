import type { Selection } from "./driver-contract.ts";
import type { Track } from "./provider.ts";
import type { Queue } from "./queue.ts";
import { type ReadAccess, source } from "./source.ts";

type Source = ReturnType<typeof source>;
export class WindowedQueue {
	#current: Source;
	#access?: ReadAccess;
	#next?: Source;
	#previous?: Source;
	#accept: (track: Track) => boolean;
	#neighbor(track?: Track) {
		return track && this.#accept(track) ? source(track, this.#access) : undefined;
	}
	constructor(queue: Queue, permission?: ReadAccess, accept: (track: Track) => boolean = () => true) {
		this.#accept = accept;
		if (!queue.track) throw Error("No selection");
		this.#access = permission;
		this.#current = source(queue.track, this.#access);
		this.update(queue);
	}
	get id() {
		return this.#current.item.id;
	}
	selection(): Selection {
		return { current: this.#current.item, next: this.#next?.item, previous: this.#previous?.item };
	}
	update(queue: Queue) {
		this.#previous?.close();
		this.#next?.close();
		const previous = queue.entries[queue.current - 1];
		const next = queue.entries[queue.current + 1];
		this.#previous = this.#neighbor(previous);
		this.#next = this.#neighbor(next);
	}
	move(queue: Queue, id: string) {
		const offset = this.#next?.item.id === id ? 1 : this.#previous?.item.id === id ? -1 : 0;
		const target = offset > 0 ? this.#next : this.#previous;
		if (!offset || !target || !queue.cue(queue.current + offset)) return false;
		const previous = this.#current;
		this.#current = target;
		const adjacent = queue.entries[queue.current + offset];
		if (offset > 0) {
			this.#previous?.close();
			this.#previous = previous;
			this.#next = this.#neighbor(adjacent);
		} else {
			this.#next?.close();
			this.#next = previous;
			this.#previous = this.#neighbor(adjacent);
		}
		return true;
	}
	close() {
		this.#current.close();
		this.#previous?.close();
		this.#next?.close();
	}
}
