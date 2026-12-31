import type { SessionId } from "@earendil-works/pi-roam/v1";
import { type Demand, type JukeShare, type Publish, sharePage, type Transfer } from "./jukebox.ts";

const lifetime = 30 * 60_000;
const ticketLife = 10_000;
const readWait = 15_000;

type Sender = {
	person: string;
	signIn: string;
	incarnation: string;
	valid: () => boolean;
	release: () => void;
	demand: (pages: Demand[]) => void;
};
type Ticket = Transfer & { source: Source; signIn: string; guard: string; until: number };
type Reader = { missing: Set<number>; check: () => void };

export class Source {
	readonly id = crypto.randomUUID();
	readonly expires = Date.now() + lifetime;
	readonly deadline = performance.now() + lifetime;
	readonly session: SessionId;
	readonly recording: Publish;
	readonly owner: Sender;
	readonly cache = new Map<number, Uint8Array>();
	readonly requests = new Map<number, Demand>();
	readonly readers = new Set<Reader>();
	readonly uploads = new Map<string, () => void>();
	readonly #timer: ReturnType<typeof setTimeout>;
	readonly #notify: () => void;
	constructor(session: SessionId, recording: Publish, owner: Sender, notify: () => void, end: () => void) {
		this.session = session;
		this.recording = recording;
		this.owner = owner;
		this.#notify = notify;
		this.#timer = setTimeout(end, lifetime);
	}
	active() {
		return Date.now() < this.expires && performance.now() < this.deadline && this.owner.valid();
	}
	close() {
		clearTimeout(this.#timer);
		this.cache.clear();
		this.requests.clear();
		for (const cancel of this.uploads.values()) cancel();
		this.recheck();
		this.owner.demand([]);
		this.owner.release();
		this.#notify();
	}
	recheck() {
		for (const reader of this.readers) reader.check();
	}
	view(person: string): JukeShare {
		const { key, insertedAt, type, size } = this.recording;
		return { id: this.id, key, insertedAt, type, size, expires: this.expires, mine: person === this.owner.person };
	}
	accepts({ id, start, count, write, request }: Transfer, signIn: string) {
		if (id !== this.id || start + count > this.recording.size) return false;
		if (!write) return request === undefined;
		const page = this.requests.get(start);
		return signIn === this.owner.signIn && page !== undefined && page.request === request && page.count === count;
	}
	async receive({ request, start, count }: Transfer, body: AsyncIterable<Uint8Array>, valid: () => boolean) {
		if (!request || this.uploads.has(request)) return false;
		const canceled = Promise.withResolvers<false>();
		const cancel = () => canceled.resolve(false);
		this.uploads.set(request, cancel);
		const timer = setTimeout(cancel, readWait);
		let bytes: Uint8Array | undefined = new Uint8Array(count);
		const read = async () => {
			let offset = 0;
			for await (const part of body) {
				if (!bytes || !valid()) return false;
				bytes.set(part, offset);
				offset += part.length;
			}
			return offset === count;
		};
		try {
			if (
				!(await Promise.race([read(), canceled.promise])) ||
				!valid() ||
				this.requests.get(start)?.request !== request
			)
				return false;
			this.supply(start, bytes);
			return true;
		} finally {
			bytes = undefined;
			clearTimeout(timer);
			this.uploads.delete(request);
		}
	}
	supply(start: number, bytes: Uint8Array) {
		this.requests.delete(start);
		this.cache.set(start, bytes);
		if (this.cache.size > 8) this.cache.delete(this.cache.keys().next().value!);
		this.recheck();
		this.owner.demand([...this.requests.values()]);
	}
	#discard() {
		let changed = false;
		for (const key of this.requests.keys()) {
			if ([...this.readers].some((r) => r.missing.has(key))) continue;
			this.uploads.get(this.requests.get(key)!.request)?.();
			this.requests.delete(key);
			changed = true;
		}
		if (changed) this.owner.demand([...this.requests.values()]);
	}
	async read({ start, count }: Transfer, valid: () => boolean, signal: AbortSignal) {
		const end = start + count;
		const missing = new Set<number>();
		for (let i = start - (start % sharePage); i < end; i += sharePage) missing.add(i);
		const fresh = [...missing].filter((i) => !this.cache.has(i) && !this.requests.has(i));
		if (this.requests.size + fresh.length > 4) return "busy" as const;
		const out = new Uint8Array(count);
		const fill = () => {
			for (const i of missing) {
				const bytes = this.cache.get(i);
				if (!bytes) continue;
				this.cache.delete(i);
				this.cache.set(i, bytes);
				out.set(bytes.subarray(Math.max(0, start - i), end - i), Math.max(0, i - start));
				missing.delete(i);
			}
		};
		fill();
		if (!missing.size) return out;
		return new Promise<Uint8Array | undefined>((resolve) => {
			const finish = () => {
				clearTimeout(timer);
				signal.removeEventListener("abort", finish);
				this.readers.delete(reader);
				this.#discard();
				resolve(missing.size ? undefined : out);
			};
			const reader = {
				missing,
				check: () => {
					if (!valid()) return finish();
					fill();
					if (!missing.size) finish();
				},
			};
			const timer = setTimeout(finish, readWait);
			this.readers.add(reader);
			signal.addEventListener("abort", finish, { once: true });
			for (const i of fresh)
				this.requests.set(i, {
					id: this.id,
					start: i,
					count: Math.min(sharePage, this.recording.size - i),
					request: crypto.randomUUID(),
				});
			if (fresh.length) this.owner.demand([...this.requests.values()]);
		});
	}
}

export class Shares {
	readonly sources = new Map<SessionId, Source>();
	readonly tickets = new Map<string, Ticket>();
	readonly running = new Set<Ticket>();
	#timer?: ReturnType<typeof setInterval>;
	start(session: SessionId, recording: Publish, owner: Sender, notify: () => void) {
		if (this.sources.has(session)) return "busy";
		if (this.sources.size >= 8) return "capacity";
		const source = new Source(session, recording, owner, notify, () => this.end(source));
		this.sources.set(session, source);
		notify();
		return source.id;
	}
	end(source: Source) {
		if (this.sources.get(source.session) !== source) return;
		this.sources.delete(source.session);
		for (const [id, t] of this.tickets) if (t.source === source) this.tickets.delete(id);
		this.#sweep();
		source.close();
	}
	#sweep() {
		for (const [id, t] of this.tickets) {
			if (t.until > performance.now()) break;
			this.tickets.delete(id);
		}
		if (!this.tickets.size) {
			clearInterval(this.#timer);
			this.#timer = undefined;
		}
	}
	#full(entries: Iterable<Ticket>, max: number, write: boolean, signIn: string) {
		let total = 0,
			perLogin = 0;
		for (const t of entries)
			if (t.write === write && (++total >= max || (t.signIn === signIn && ++perLogin >= 4))) return true;
		return false;
	}
	issue(source: Source, request: Transfer, signIn: string, guard: string, incarnation: string) {
		this.#sweep();
		if (request.write && source.owner.incarnation !== incarnation) return "";
		if (
			!source.accepts(request, signIn) ||
			!source.active() ||
			this.#full(this.tickets.values(), 64, request.write, signIn)
		)
			return "";
		const id = crypto.randomUUID();
		this.tickets.set(id, { ...request, signIn, guard, source, until: performance.now() + ticketLife });
		this.#timer ??= setInterval(() => this.#sweep(), ticketLife);
		return id;
	}
	take(id: string, signIn: string) {
		const ticket = this.tickets.get(id);
		if (!ticket || ticket.signIn !== signIn) return;
		this.tickets.delete(id);
		if (ticket.until <= performance.now() || !ticket.source.accepts(ticket, signIn)) return;
		if (this.#full(this.running, 32, ticket.write, signIn)) return "busy";
		this.running.add(ticket);
		return ticket;
	}
}
