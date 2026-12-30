import { randomInt } from "node:crypto";
import type { JukeAction, JukeCommand, JukeView, SharedTrack } from "./jukebox.ts";
import type { Page, Sessions, SessionTransport } from "./transport.ts";

type Rights = Pick<JukeView, "admin" | "manage" | "guard">;
export class SessionQueue {
	revision = randomInt(2 ** 47);
	allowViewers: boolean;
	#queue: SharedTrack[] = [];
	#index = -1;
	readonly audio: SessionTransport;
	constructor(session: string, sessions: Sessions, allowViewers: boolean) {
		this.allowViewers = allowViewers;
		const audio = sessions.open(session, {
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
		return this.audio.shared(c, now);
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
	#manage(c: JukeCommand, now: number) {
		const { op, index, to, tracks } = c;
		const current = this.#queue[this.#index];
		switch (op) {
			case "stop":
			case "reset":
			case "next":
			case "previous":
			case "seek":
			case "rate":
				return this.shared({ op, pos: c.pos, rate: c.rate }, now);
			case "clear":
				this.#queue = [];
				this.#index = -1;
				this.revision++;
				return this.audio.change(now, true);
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
				const insertedAt = ++this.revision;
				this.#queue = prior.concat(tracks.map((t) => ({ ...t, insertedAt })));
				if (prior.length) return true;
				this.#index = selected;
				return this.audio.change(now, op === "replace");
			}
			case "remove":
			case "move": {
				if (index === undefined || !this.#queue[index] || (op === "move" && (to === undefined || !this.#queue[to])))
					return false;
				const queue = this.#queue.slice();
				const [entry] = queue.splice(index, 1);
				if (op === "move") queue.splice(to!, 0, entry);
				this.#queue = queue;
				this.revision++;
				this.#index = queue.indexOf(current);
				if (this.#index >= 0) return true;
				this.#index = Math.min(index, queue.length - 1);
				return this.audio.change(now, !queue.length);
			}
			default:
				return false;
		}
	}
}
