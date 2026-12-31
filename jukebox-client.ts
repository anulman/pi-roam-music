import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { JukeCommand, JukeView, SharedTrack } from "./commands/jukebox.ts";
import type { Listener } from "./driver-contract.ts";
import type { Library, Track } from "./provider.ts";
import type { Relay } from "./relay.ts";

export type Action = Omit<JukeCommand, "lease" | "seq" | "revision" | "epoch">;
export function command({ lease, seq, revision, epoch }: JukeView, action: Action): JukeCommand {
	return { ...action, lease, seq: seq + 1, revision, epoch };
}
export function occurrence(row: SharedTrack) {
	return `${row.insertedAt}:${row.key}`;
}
export function selection(view: JukeView) {
	const row = view.queue[view.index];
	if (row) return { ...view, key: occurrence(row), duration: row.duration };
}
export type Listening = { session: SessionId; pairs: Pairings; output: Listener; view: JukeView; relay?: Relay };

export type ReturnCue = { session: SessionId; view: JukeView; track: Track; relay?: Relay };
export function sameCue(before: JukeView, current: JukeView) {
	const row = current.queue[current.index];
	return (
		!!row &&
		before.guard === current.guard &&
		before.barrier === current.barrier &&
		occurrence(before.queue[before.index]) === occurrence(row)
	);
}
export function unchanged(before: JukeView, current: JukeView) {
	return sameCue(before, current) && before.epoch === current.epoch && before.revision === current.revision;
}
export class Pairings {
	tab = crypto.randomUUID();
	privateView = false;
	shareMessage = "";
	viewedFrom?: string;
	#pairs = new Map<string, { title: string; track: Track }>();
	publish(tracks: readonly Track[], revision: number) {
		return tracks.map((track) => {
			const row = {
				key: crypto.randomUUID(),
				insertedAt: revision + 1,
				title: Array.from(track.title.trim() || "Untitled track")
					.slice(0, 160)
					.join(""),
				duration: 0,
			};
			this.pair(row, track);
			return row;
		});
	}
	pair(row: SharedTrack, track?: Track) {
		if (track) this.#pairs.set(occurrence(row), { title: row.title, track });
		else this.#pairs.delete(occurrence(row));
	}
	retain(queue: readonly SharedTrack[]) {
		const keys = new Set(queue.map(occurrence));
		for (const key of this.#pairs.keys()) if (!keys.has(key)) this.#pairs.delete(key);
	}
	resolve(row: SharedTrack | undefined, library?: Library) {
		if (!row || !library) return;
		const pair = this.#pairs.get(occurrence(row));
		return pair && pair.title === row.title && library.tracks.includes(pair.track) ? pair.track : undefined;
	}
}
