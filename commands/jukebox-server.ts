import {
	type AdmitSelf,
	allow,
	callerKeyOf,
	constant,
	deny,
	type FacetHost,
	type FacetSelf,
	forbidden,
	type PersonId,
	type PiRoamPrincipal,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import { callerKey, Gives, ServerRuntime, SessionAccess } from "@earendil-works/pi-roam/v1/server";

import {
	type Demand,
	isPolicy,
	Jukebox,
	JukeDecision,
	type JukeProposal,
	JukeRequest,
	type SavedQueue,
} from "./jukebox.ts";
import { connect, Route } from "./session-output.ts";
import { SessionQueue } from "./session-queue.ts";
import type { SessionStore } from "./session-store.ts";
import { Membership, serveShares } from "./share-server.ts";
import type { Sessions } from "./transport.ts";

const now = () => Math.floor(performance.now());

export class Room {
	readonly queue: SessionQueue;
	readonly listeners = new Set<() => void>();
	timer?: ReturnType<typeof setTimeout>;
	readonly store: SessionStore;
	readonly id: string;
	saved?: SavedQueue;
	checkpoint?: ReturnType<typeof setInterval>;
	seekTimer?: ReturnType<typeof setTimeout>;
	nextSeekSave = 0;
	reconcile?: () => void;
	closed = false;
	failed = false;
	constructor(id: string, audio: Sessions, store: SessionStore, allow: boolean) {
		this.store = store;
		this.id = id;
		this.saved = store.load(id);
		this.queue = new SessionQueue(id, audio, allow, this.saved, (next) => this.save(next));
	}
	persist(force = false) {
		if (this.closed) return;
		const time = now();
		const data = this.queue.snapshot(time);
		if (!data) return;
		const { playing, ...next } = data;
		if (playing && !this.checkpoint) this.checkpoint = setInterval(() => this.persist(true), 5000);
		if (!playing) {
			clearInterval(this.checkpoint);
			this.checkpoint = undefined;
		}
		const seeking = this.queue.seekEpoch === this.queue.audio.epoch;
		if (!force && this.saved?.queue === next.queue && this.saved.index === next.index) {
			if (playing) return;
			if (seeking && time < this.nextSeekSave) {
				this.seekTimer ??= setTimeout(() => this.persist(true), this.nextSeekSave - time);
				return;
			}
		}
		if (seeking) this.nextSeekSave = time + 1000;
		this.cancelSeek();
		return this.save(next);
	}
	cancelSeek() {
		clearTimeout(this.seekTimer);
		this.seekTimer = undefined;
		this.queue.seekEpoch = undefined;
	}
	save(next: SavedQueue) {
		try {
			this.store.save(this.id, next, this.saved);
			if (next.queue !== this.saved?.queue || next.index !== this.saved.index) {
				this.cancelSeek();
				this.nextSeekSave = 0;
			}
			this.saved = next.queue.length ? next : undefined;
			this.failed = false;
			return true;
		} catch {
			if (!this.failed) console.warn("Music session checkpoint failed. Check server storage.");
			this.failed = true;
			return false;
		}
	}
	close(save: boolean) {
		if (save) this.persist(true);
		this.closed = true;
		this.reconcile?.();
		this.cancelSeek();
		clearInterval(this.checkpoint);
		clearTimeout(this.timer);
		this.queue.audio.dispose();
	}
	notify() {
		this.reconcile?.();
		const saved = this.persist() !== false;
		clearTimeout(this.timer);
		for (const update of this.listeners) update();
		const delay = this.queue.audio.delay(now());
		if (delay !== undefined)
			this.timer = setTimeout(() => {
				this.queue.audio.advance(now());
				this.notify();
			}, delay);
		return saved;
	}
	run(change: (t: number) => boolean) {
		if (this.closed) return false;
		const t = now();
		const tick = this.queue.audio.advance(t);
		const ok = change(t);
		if (ok || tick) return this.notify() && ok;
		return false;
	}
}

type Offer = {
	from: SessionId;
	to: SessionId;
	person: PersonId;
	action: JukeProposal;
	revision: number;
	epoch: number;
	source: string;
	target: string;
	until: number;
};
export function serveJukebox(
	host: FacetHost<PiRoamPrincipal>,
	self: FacetSelf,
	ledger: () => {
		sessions: SessionStore;
		viewers(id: string, allow?: boolean): boolean;
	},
) {
	const shares = serveShares(host, self);
	const rooms = new Map<SessionId, Room>();
	const media = new Map<SessionId, ReturnType<typeof shares>>();
	const offers = new Map<string, Offer>();
	const close = () => {
		for (const id of rooms.keys()) retire(id, true);
		offers.clear();
	};
	const route = connect(host, self, close);
	function room(session: SessionId) {
		let box = rooms.get(session);
		if (!box) {
			const audio = route();
			if (!audio) throw forbidden("Session audio unavailable");
			const db = ledger();
			box = new Room(session, audio, db.sessions, db.viewers(session));
			rooms.set(session, box);
			media.set(session, shares(session, box));
		}
		return box;
	}
	const expire = (session: SessionId) => {
		for (const [id, p] of offers) if (p.from === session || p.to === session) offers.delete(id);
	};
	const retire = (session: SessionId, save = false) => {
		expire(session);
		rooms.get(session)?.close(save);
		rooms.delete(session);
		media.delete(session);
	};
	host.serve(
		Membership,
		({ session, caller }, live) => {
			const access = live.get(SessionAccess, { session, callerKey: caller }).answer;
			const place = live.get(Gives, { workspace: session, callerKey: caller }).answers;
			const guard = live.writable(crypto.randomUUID());
			const authority = live.writable(crypto.randomUUID());
			let agent: string | undefined;
			let wasAdmin = false;
			live.on(place, ({ value }) => {
				const admin = !!value[session]?.ticks.includes("share");
				if (admin !== wasAdmin) authority.set(crypto.randomUUID());
				wasAdmin = admin;
			});
			live.on(access, ({ value }) => {
				const current = value?.ticks.includes("read") ? value.agentThing : undefined;
				if (agent !== current) {
					agent = current;
					guard.set(crypto.randomUUID());
				}
				authority.set(crypto.randomUUID());
			});
			return {
				rights: live.derive([access, place, guard, authority], ([a, g, guard, authority]) => {
					const ticks = Object.hasOwn(g, session) ? g[session]?.ticks : undefined;
					const read = !!ticks && !!a?.ticks.includes("read");
					const admin = read && !!ticks?.includes("share");
					return { read, admin, participant: admin || (read && !!a?.ticks.includes("send")), guard, authority };
				}),
			};
		},
		{ linger: 65000 },
	);
	function admit({ session }: { session: SessionId }, who: PiRoamPrincipal, live: AdmitSelf) {
		if (who.kind !== "person") return constant(deny("Session members only"));
		const rights = live.get(Membership, { session, caller: callerKey(who) }).rights;
		return live.derive([rights, live.get(Route, {}).active], ([r, active]) =>
			r.read && active ? allow({}) : deny("Session members only"),
		);
	}
	host.serve(
		Jukebox,
		({ session, tab }, who, _, live) => {
			const box = room(session),
				queue = box.queue;
			const rights = live.get(Membership, { session, caller: callerKey(who) }).rights;
			const page = queue.audio.open();
			const runtime = live.registry(ServerRuntime);
			const sharing = media.get(session)!;
			const requests = live.writable<Demand[]>([]);
			let lifetime: AbortSignal | undefined;
			if (who.kind !== "person") throw forbidden("Session members only");
			const pulse = live.writable(0);

			live.open(
				async (ctx) => {
					lifetime = ctx.abortSignal;
					const update = () => {
						if (!ctx.abortSignal?.aborted) pulse.set(pulse.value + 1);
					};
					box.listeners.add(update);
					return update;
				},
				(update) => {
					box.listeners.delete(update);
					box.run((t) => {
						queue.audio.close(page, t);
						return true;
					});
				},
			);
			const current = () => {
				const r = rights.value;
				return { guard: r.guard, admin: r.admin, manage: r.read && (r.participant || queue.allowViewers) };
			};
			return {
				demand: live.derive([requests], ([pages]) => pages),
				view: live.derive([pulse, rights], () => ({ ...queue.view(page, current()), ...sharing.info(who.person) })),
				share: async (input, ctx) =>
					current().manage
						? sharing.share(input, ctx, runtime.value, tab, (pages) => {
								if (!lifetime?.aborted) requests.set(pages);
							})
						: "denied",
				unshare: async ({ id }, ctx) => rights.value.read && sharing.unshare(id, ctx.principal, rights.value.admin),
				transfer: async (request, ctx) =>
					rights.value.read ? sharing.transfer(request, ctx.principal, rights.value.guard, ctx.incarnation) : "",
				time: async () => now(),
				act: async (command) => rights.value.read && box.run((t) => queue.act(page, command, t, current())),
			};
		},
		{ admit },
	);
	host.serve(
		JukeRequest,
		({ to, person }, _, { from }, live) => {
			const caller = callerKeyOf({ kind: "person", person });
			const source = live.get(Membership, { session: from, caller }).rights;
			const target = live.get(Membership, { session: to, caller }).rights;
			return {
				request: async ({ action }) => {
					const id = crypto.randomUUID();
					if (!source.value.read || !target.value.read || !route()) return id;
					if (isPolicy(action) && (from !== to || !target.value.admin)) return id;
					const queue = room(to).queue;
					if (
						!(source.value.participant || room(from).queue.allowViewers) ||
						!(target.value.participant || queue.allowViewers)
					)
						return id;
					const t = now();
					for (const [key, p] of offers) if (p.until <= t) offers.delete(key);
					if (offers.size < 512)
						offers.set(id, {
							from,
							to,
							person,
							action,
							revision: queue.revision,
							epoch: queue.audio.epoch,
							source: source.value.authority,
							target: target.value.authority,
							until: t + 60_000,
						});
					return id;
				},
			};
		},
		{
			admit: (_, who) =>
				constant(who.kind === "worker" ? allow({ from: who.session }) : deny("Session workers only")),
		},
	);
	host.serve(
		JukeDecision,
		({ from, to, card }, who, _, live) => {
			if (who.kind !== "person") throw forbidden("Session members only");
			const caller = callerKey(who);
			const source = live.get(Membership, { session: from, caller }).rights;
			const target = live.get(Membership, { session: to, caller }).rights;
			const a = room(from),
				b = room(to),
				queue = b.queue;
			const pulse = live.writable(0);

			const permitted = () =>
				source.value.read &&
				target.value.read &&
				(source.value.participant || a.queue.allowViewers) &&
				(target.value.participant || queue.allowViewers);
			const pending = () => {
				const p = offers.get(card);
				if (!p || p.from !== from || p.to !== to || p.person !== who.person) return;
				if (
					!permitted() ||
					p.source !== source.value.authority ||
					p.target !== target.value.authority ||
					(isPolicy(p.action)
						? from !== to || !target.value.admin
						: p.revision !== queue.revision || p.epoch !== queue.audio.epoch) ||
					p.until <= now()
				) {
					offers.delete(card);
					return;
				}
				return p;
			};
			live.open(
				async (ctx) => {
					const update = () => {
						if (!ctx.abortSignal?.aborted) pulse.set(pulse.value + 1);
					};
					a.listeners.add(update);
					b.listeners.add(update);
					return update;
				},
				(update) => {
					a.listeners.delete(update);
					b.listeners.delete(update);
				},
			);
			const can = live.derive([pulse, source, target], () => permitted());
			return {
				allowed: can,
				action: live.derive([pulse, source, target], () => pending()?.action ?? null),
				revision: live.derive([pulse], () => queue.revision),
				epoch: live.derive([pulse], () => queue.audio.epoch),
				answer: async ({ approve }) =>
					b.run((t) => {
						const p = pending();
						if (!p) return false;
						offers.delete(card);
						if (!approve) return true;
						if (!isPolicy(p.action)) return queue.shared(p.action, t);
						const allowViewers = p.action.op === "allow-viewers";
						queue.allowViewers = ledger().viewers(to, allowViewers);
						queue.revision++;
						expire(to);
						return queue.allowViewers === allowViewers;
					}),
				direct: async ({ action, revision, epoch }) =>
					!card &&
					permitted() &&
					b.run((t) => queue.revision === revision && queue.audio.epoch === epoch && queue.shared(action, t)),
			};
		},
		{
			admit: ({ from, to }, who, live) => {
				if (who.kind !== "person") return constant(deny("Session members only"));
				const caller = callerKey(who);
				return live.derive(
					[
						live.get(Membership, { session: from, caller }).rights,
						live.get(Membership, { session: to, caller }).rights,
						live.get(Route, {}).active,
					],
					([a, b, active]) => (a.read && b.read && active ? allow({}) : deny("Session members only")),
				);
			},
		},
	);
	return { retire, close };
}
