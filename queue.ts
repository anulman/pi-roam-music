import type { QueueCommand } from "./commands/contract.ts";
import type { Track } from "./provider.ts";

export const batchLimit = 100;
const queueLimit = 1000;

export class Queue {
	#entries: Track[] = [];
	#current = -1;
	#revision = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000_000;
	get entries(): readonly Track[] {
		return this.#entries;
	}
	get current() {
		return this.#current;
	}
	get revision() {
		return this.#revision;
	}
	get track() {
		return this.#entries[this.#current];
	}

	inspect(offset = 0, limit = 10) {
		const start = Math.max(0, Math.trunc(offset));
		const entries = this.#entries.slice(start, start + Math.max(1, Math.min(20, Math.trunc(limit))));
		return {
			offset: start,
			entries: entries.map(({ id, title }, i) => ({
				position: start + i,
				id,
				title: Array.from(title).slice(0, 96).join(""),
			})),
		};
	}

	restore(entries: readonly Track[], cue: number) {
		if (
			this.#entries.length ||
			entries.length > queueLimit ||
			!Number.isInteger(cue) ||
			cue < -1 ||
			cue >= entries.length
		)
			throw Error("Invalid cue");
		this.#entries = [...entries];
		this.#current = cue;
		this.invalidate();
	}
	reconcile(tracks: readonly Track[]) {
		const available = new Map(tracks.map((track) => [track.id, track]));
		let current = -1;
		const retained: Track[] = [];
		this.#entries.forEach((track, i) => {
			const next = available.get(track.id);
			if (!next) return;
			if (i === this.#current) current = retained.length;
			retained.push(next);
		});
		this.#entries = retained;
		this.#current = current;
		this.invalidate();
	}
	invalidate() {
		this.#revision++;
	}
	uncue() {
		this.#current = -1;
		this.invalidate();
	}
	cue(position: number) {
		if (!Number.isInteger(position) || !this.#entries[position]) return false;
		this.#current = position;
		this.#revision++;
		return true;
	}

	edit(command: QueueCommand, library: readonly Track[]) {
		const { cmd, ids, revision, position, to } = command;
		if (revision !== undefined && revision !== this.#revision) return "stale";
		if (cmd === "replace" || cmd === "append" || cmd === "insertNext") {
			if (!ids?.length || ids.length > batchLimit) return "invalid";
			if (cmd !== "replace" && ids.length + this.#entries.length > queueLimit) return "full";
			const byId = new Map(library.map((t) => [t.id, t]));
			const selected: Track[] = [];
			for (const id of ids) {
				const track = byId.get(id);
				if (!track) return "stale";
				selected.push(track);
			}
			if (cmd === "replace") {
				this.#entries = selected;
				this.#current = -1;
			} else this.#entries.splice(cmd === "append" ? this.#entries.length : this.#current + 1, 0, ...selected);
		} else {
			if (revision === undefined) return "invalid";
			if (cmd === "clear") {
				this.#entries = [];
				this.#current = -1;
			} else {
				if (position === undefined || !Number.isInteger(position) || !this.#entries[position]) return "invalid";
				if (cmd === "remove") {
					this.#entries.splice(position, 1);
					if (position === this.#current) this.#current = -1;
					else if (position < this.#current) this.#current--;
				} else if (cmd === "move") {
					if (to === undefined || !Number.isInteger(to) || !this.#entries[to]) return "invalid";
					const [item] = this.#entries.splice(position, 1);
					this.#entries.splice(to, 0, item);
					if (this.#current === position) this.#current = to;
					else if (position < this.#current && this.#current <= to) this.#current--;
					else if (to <= this.#current && this.#current < position) this.#current++;
				} else return "invalid";
			}
		}
		this.#revision++;
	}
}
