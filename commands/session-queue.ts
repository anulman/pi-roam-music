import { randomInt } from "node:crypto";
import type { JukeAction, JukeCommand, JukeView, SavedQueue, SharedTrack } from "./jukebox.ts";
import type { Page, Sessions, SessionTransport } from "./transport.ts";

type Rights = Pick<JukeView, "admin" | "manage" | "guard">;
export class SessionQueue {
	revision = randomInt(2 ** 47);
	seekEpoch?: number;
	allowViewers: boolean;
	#queue: SharedTrack[] = [];
	#index = -1;
	readonly audio: SessionTransport;
	readonly commit?: (next: SavedQueue) => boolean;
	constructor(
		session: string,
		sessions: Sessions,
		allowViewers: boolean,
		saved?: SavedQueue,
		commit?: (next: SavedQueue) => boolean,
	) {
		this.commit = commit;
		this.allowViewers = allowViewers;
		if (saved) {
			this.#queue = saved.queue;
			this.#index = saved.index;
		}
		const audio = sessions.open(session, {
			resume: saved && { pos: saved.pos, rate: 1 },
			current: () => {
				const t = this.#queue[this.#index];
				if (t) return { key: `${t.insertedAt}:${t.key}`, duration: t.duration };
			},
			duration: (duration) => {
				this.#queue = this.#queue.map((t, i) => (this.#index === i ? { ...t, duration } : t));
			},
			next: () => this.#select(this.#index + 1),
		});
		if (!audio) throw new Error("Session audio unavailable");
		this.audio = audio;
	}
	contains({ key, insertedAt }: Pick<SharedTrack, "key" | "insertedAt">) {
		return this.#queue.some((t) => t.key === key && t.insertedAt === insertedAt);
	}
	snapshot(now: number) {
		const clock = this.audio.snapshot(now);
		if (clock) return { pos: clock.pos, playing: clock.playing, queue: this.#queue, index: this.#index };
	}
	view(page: Page, rights: Rights): JukeView {
		return {
			...this.audio.view(page),
			...rights,
			allowViewers: this.allowViewers,
			revision: this.revision,
			queue: this.#queue,
			index: this.#index,
		};
	}
	#select(index: number) {
		if (!this.#queue[index]) return false;
		this.#index = index;
		return true;
	}
	shared(c: JukeAction, now: number) {
		if (c.op === "next" || c.op === "previous")
			return this.#select(this.#index + (c.op === "next" ? 1 : -1)) && this.audio.change(now);
		if (c.op !== "seek" && c.op !== "stop" && c.op !== "reset") return false;
		if (!this.audio.shared(c, now)) return false;
		if (c.op === "seek") this.seekEpoch = this.audio.epoch;
		return true;
	}
	act(page: Page, c: JukeCommand, now: number, rights: Rights) {
		if (!page.lease || c.lease !== page.lease || c.seq !== page.seq + 1) return false;
		if (c.op !== "pause" && (c.epoch !== this.audio.epoch || c.revision !== this.revision)) return false;
		const ok = ["join", "pause", "ready", "stall", "ended"].includes(c.op)
			? this.audio.report(page, c, now, rights)
			: rights.manage && this.#manage(c, now);
		if (ok) page.seq = c.seq;
		return ok;
	}
	#edit(queue: SharedTrack[], fallback: number, now: number, replace = false) {
		const clock = this.audio.snapshot(now);
		if (!clock) return false;
		const prior = queue.indexOf(this.#queue[this.#index]);
		const index = prior >= 0 ? prior : Math.min(fallback, queue.length - 1);
		const pos = prior >= 0 ? clock.pos : 0;
		if (this.commit && !this.commit({ queue, index, pos })) return false;
		this.#queue = queue;
		this.#index = index;
		this.revision++;
		return prior >= 0 || this.audio.change(now, replace || !queue.length);
	}
	#manage(c: JukeCommand, now: number) {
		const { op, index, to, tracks } = c;

		switch (op) {
			case "stop":
			case "reset":
			case "next":
			case "previous":
			case "seek":
				return this.shared({ op, pos: c.pos }, now);
			case "clear":
				return this.#edit([], 0, now);
			case "select":
				return index !== undefined && this.#select(index) && this.audio.change(now);
			case "replace":
			case "append": {
				const prior = op === "append" ? this.#queue : [];
				const selected = op === "append" ? 0 : (index ?? 0);
				if (
					!tracks?.length ||
					!tracks[selected] ||
					prior.length + tracks.length > 100 ||
					tracks.some((t) => !t.title.trim())
				)
					return false;
				const keys = prior.map((t) => t.key).concat(tracks.map((t) => t.key));
				if (new Set(keys).size !== keys.length) return false;
				const insertedAt = this.revision + 1;
				const queue = prior.concat(
					tracks.map(({ key, title, duration }) => ({ key, title, duration, insertedAt })),
				);
				return this.#edit(queue, selected, now, op === "replace");
			}
			case "remove":
			case "move": {
				if (index === undefined || !this.#queue[index] || (op === "move" && (to === undefined || !this.#queue[to])))
					return false;
				const queue = this.#queue.slice();
				const [entry] = queue.splice(index, 1);
				if (op === "move") queue.splice(to!, 0, entry);
				return this.#edit(queue, index, now);
			}
			default:
				return false;
		}
	}
}
