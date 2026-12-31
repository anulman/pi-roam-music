import { DatabaseSync } from "node:sqlite";
import type { PersonId } from "@earendil-works/pi-roam/v1";
import type { LibraryCore, SourceKind } from "./library-backend.ts";
import type { NamedLibrary } from "./library-contract.ts";

type Row = { owner: PersonId; kind: SourceKind; name: string; binding: string; guard: string; grants: PersonId[] };
const uuid = () => crypto.randomUUID();

// Never persist a catalog, a page credential or a playback position. The owner is immutable.
export class LibraryLedger implements LibraryCore {
	readonly db: DatabaseSync;
	readonly #rows = new Map<string, Row>();
	readonly #epochs = new Map<string, Map<string, string>>();
	readonly #retiring = new Map<string, string>();
	readonly #creating = new Set<string>();
	readonly listeners = new Set<() => void>();
	readonly people: () => readonly string[];
	#closed = false;
	constructor(path: string, people: () => readonly string[]) {
		this.people = people;
		this.db = new DatabaseSync(path);
		this.db.exec("CREATE TABLE IF NOT EXISTS libraries (id TEXT PRIMARY KEY, record TEXT NOT NULL) STRICT");
		for (const { id, record } of this.db.prepare("SELECT id,record FROM libraries").all()) {
			const row: Row = JSON.parse(String(record));
			this.#rows.set(String(id), { ...row, guard: uuid() });
		}
	}
	close() {
		this.#closed = true;
		this.#rows.clear();
		this.#notify();
		this.db.close();
	}
	#notify() {
		for (const update of this.listeners) update();
	}
	#save(id: string, row: Row) {
		this.db.prepare("INSERT OR REPLACE INTO libraries VALUES (?,?)").run(id, JSON.stringify(row));
		const epochs = this.#epochs.get(id);
		if (epochs)
			for (const person of epochs.keys())
				if (person !== row.owner && !row.grants.includes(person as PersonId)) epochs.delete(person);
		this.#rows.set(id, row);
		this.#notify();
	}
	active(person: string) {
		return !this.#closed && this.people().includes(person);
	}
	owns(owner: string, id: string, kind: SourceKind) {
		const row = this.#rows.get(id);
		return row?.owner === owner && row.kind === kind && this.active(owner);
	}
	binding(id: string) {
		return this.#rows.get(id)?.binding ?? this.#retiring.get(id);
	}
	tokens() {
		return [...this.#rows.values()].filter((r) => r.kind === "dropbox").map((r) => r.binding);
	}
	guard(id: string) {
		return this.#rows.get(id)?.guard ?? "";
	}
	epoch(id: string, person: string) {
		let epochs = this.#epochs.get(id);
		if (!epochs) {
			epochs = new Map();
			this.#epochs.set(id, epochs);
		}
		let token = epochs.get(person);
		if (!token) {
			token = uuid();
			epochs.set(person, token);
		}
		return token;
	}
	changed(id: string) {
		this.#epochs.delete(id);
		const row = this.#rows.get(id);
		if (row) {
			row.guard = uuid();
			this.#notify();
		}
	}
	async create(owner: string, kind: SourceKind, name: string, setup: Parameters<LibraryCore["create"]>[3]) {
		const id = uuid();
		name = name.trim();
		if (
			!this.active(owner) ||
			!name ||
			name.length > 64 ||
			/[\p{Cc}\p{Cf}\\/]/u.test(name) ||
			this.#creating.has(owner) ||
			this.#rows.size + this.#creating.size >= 256 ||
			[...this.#rows.values()].filter((r) => r.owner === owner).length >= 16
		)
			throw Error("Cannot create library");
		this.#creating.add(owner);
		try {
			const binding = await setup(id);
			if (!this.active(owner) || !binding || binding.length > 1024) throw Error("Library unavailable");
			this.#save(id, { owner: owner as PersonId, kind, name, binding, guard: uuid(), grants: [] });
			return id;
		} finally {
			this.#creating.delete(owner);
		}
	}
	accessible(person: string, id: string, epoch: string) {
		const row = this.#rows.get(id);
		if (
			row &&
			this.active(person) &&
			this.active(row.owner) &&
			(row.owner === person || row.grants.includes(person as PersonId)) &&
			this.epoch(id, person) === epoch
		)
			return row.kind;
	}
	list(person: string, online: (kind: SourceKind, id: string) => boolean) {
		const out: NamedLibrary[] = [];
		for (const [id, { name, owner, kind, guard, grants }] of this.#rows) {
			if (owner !== person && !grants.includes(person as PersonId)) continue;
			const epoch = this.epoch(id, person);
			if (this.accessible(person, id, epoch))
				out.push({
					id,
					name,
					owner,
					kind,
					epoch,
					guard: person === owner ? guard : epoch,
					online: online(kind, id),
					...(person === owner ? { grants: [...grants] } : {}),
				});
		}
		return out;
	}
	grant(owner: string, id: string, guard: string, person: PersonId, allow: boolean) {
		const row = this.#rows.get(id);
		if (
			!row ||
			row.owner !== owner ||
			row.guard !== guard ||
			!this.active(owner) ||
			owner === person ||
			row.grants.includes(person) === allow ||
			(allow && (!this.active(person) || row.grants.length >= 64))
		)
			return false;
		this.#save(id, {
			...row,
			guard: uuid(),
			grants: allow ? [...row.grants, person] : row.grants.filter((x) => x !== person),
		});
		return true;
	}
	async remove(owner: string, id: string, guard: string, cleanup: (kind: SourceKind, id: string) => Promise<void>) {
		const row = this.#rows.get(id);
		if (!row || row.owner !== owner || row.guard !== guard) return false;
		// Commit denial before waiting on the provider. Startup keepOnly collects orphaned secrets.
		this.db.prepare("DELETE FROM libraries WHERE id=?").run(id);
		this.#rows.delete(id);
		this.#epochs.delete(id);
		this.#retiring.set(id, row.binding);
		this.#notify();
		try {
			await cleanup(row.kind, id);
		} finally {
			this.#retiring.delete(id);
		}
		return true;
	}
	async forget(people: readonly PersonId[], cleanup: (kind: SourceKind, id: string) => Promise<void>) {
		for (const [id, row] of this.#rows) {
			if (people.includes(row.owner)) await this.remove(row.owner, id, row.guard, cleanup);
			else if (row.grants.some((p) => people.includes(p)))
				this.#save(id, { ...row, guard: uuid(), grants: row.grants.filter((p) => !people.includes(p)) });
		}
	}
}
