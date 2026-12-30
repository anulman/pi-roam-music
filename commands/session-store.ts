import type { DatabaseSync } from "node:sqlite";
import { checkValue } from "@earendil-works/pi-roam/v1";
import { SavedQueue } from "./jukebox.ts";

export class SessionStore {
	readonly db: DatabaseSync;
	readonly key: (session: string) => string;
	constructor(db: DatabaseSync, key: (session: string) => string) {
		this.key = key;
		this.db = db;
		db.exec(`CREATE TABLE IF NOT EXISTS jukebox(
 session TEXT PRIMARY KEY, pos INTEGER NOT NULL, rate REAL NOT NULL, selected INTEGER NOT NULL, tracks TEXT NOT NULL
 ) STRICT`);
	}
	load(id: string): SavedQueue | undefined {
		const row = this.db.prepare("SELECT pos,rate,selected,tracks FROM jukebox WHERE session=?").get(this.key(id));
		if (!row) return;
		try {
			const data = {
				pos: row.pos,
				rate: row.rate,
				index: row.selected,
				queue: JSON.parse(String(row.tracks)),
			} as SavedQueue;
			if (checkValue(SavedQueue, data) !== undefined) return;
			const current = data.queue[data.index];
			if (
				!current ||
				(current.duration && data.pos > current.duration) ||
				new Set(data.queue.map((t) => t.key)).size !== data.queue.length
			)
				return;
			return data;
		} catch {
			return;
		}
	}
	clear(id: string) {
		this.db.prepare("DELETE FROM jukebox WHERE session=?").run(this.key(id));
	}
	save(id: string, next: SavedQueue, prior?: SavedQueue) {
		if (!next.queue.length) {
			if (prior) this.clear(id);
			return;
		}
		const { queue, index, pos, rate } = next;
		if (prior?.queue === queue) {
			if (prior.index !== index || prior.pos !== pos || prior.rate !== rate)
				this.db
					.prepare("UPDATE jukebox SET pos=?,rate=?,selected=? WHERE session=?")
					.run(pos, rate, index, this.key(id));
			return;
		}
		this.db
			.prepare("INSERT OR REPLACE INTO jukebox(session,pos,rate,selected,tracks) VALUES(?,?,?,?,?)")
			.run(this.key(id), pos, rate, index, JSON.stringify(queue));
	}
}
