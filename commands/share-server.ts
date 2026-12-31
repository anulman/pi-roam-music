import {
	BACKGROUND_CONTEXT,
	bool,
	CallerKey,
	type Ctx,
	callerKeyOf,
	checkValue,
	type FacetHost,
	type FacetSelf,
	obj,
	PersonId,
	PiRoamPrincipal,
	SessionId,
	SignInId,
	str,
} from "@earendil-works/pi-roam/v1";
import { Http, type HttpRequest, type HttpResponse, type ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { music } from "../plugin.ts";
import { type Demand, Jukebox, type Publish, type Transfer } from "./jukebox.ts";
import type { Room } from "./jukebox-server.ts";
import { Shares } from "./share.ts";

export const Membership = music.local("jukebox-membership", {
	version: 1,
	params: { session: SessionId, caller: CallerKey },
	members: { rights: obj({ read: bool(), admin: bool(), participant: bool(), guard: str(), authority: str() }) },
});
const Access = music.local("share-access", {
	version: 1,
	params: { session: SessionId, person: PersonId, signIn: SignInId },
	members: { rights: obj({ read: bool(), participant: bool(), guard: str() }) },
});
const headers = { "Cache-Control": "private, no-store" };
const error = (status: number): HttpResponse => ({ kind: "error", status, headers });

export function serveShares(host: FacetHost<PiRoamPrincipal>, self: FacetSelf) {
	const pool = new Shares();
	const references = host.references(Jukebox);
	host.serve(Access, ({ session, person, signIn }, live) => {
		const member = live.get(Membership, { session, caller: callerKeyOf({ kind: "person", person }) }).rights;
		const rows = live.liveQuery(
			live.get(SignIns, {}).rows.ofPersonByLastUse,
			{ person },
			{ first: Number.MAX_SAFE_INTEGER },
		);
		const rights = live.derive([member, rows], ([m, logins]) => ({
			read: m.read && logins.rows.some((row) => row.signIn === signIn),
			participant: m.participant,
			guard: m.guard,
		}));
		const recheck = () => {
			const source = pool.sources.get(session);
			if (!source) return;
			if (!source.active()) pool.end(source);
			else source.recheck();
		};
		live.on(rights, recheck);
		live.on(references, recheck);
		return { rights };
	});
	async function handle(request: HttpRequest, ctx: Ctx): Promise<HttpResponse> {
		if (checkValue(PiRoamPrincipal, ctx.principal) !== undefined) return error(403);
		const who = ctx.principal as PiRoamPrincipal,
			signal = ctx.abortSignal;
		if (
			who?.kind !== "person" ||
			!who.signIn ||
			!signal ||
			signal.aborted ||
			request.query.size ||
			!request.headers.has("authorization")
		)
			return error(403);
		const t = pool.take(request.params.ticket, who.signIn);
		if (!t) return error(403);
		if (t === "busy") return error(429);
		const { source, start, count, write } = t;
		const done = () => pool.running.delete(t);
		signal.addEventListener("abort", done, { once: true });
		if (request.method !== (write ? "PUT" : "GET") || request.headers.has("content-encoding")) return error(403);
		const access = await ctx.get(Access, { session: source.session, person: who.person, signIn: who.signIn });
		const valid = () =>
			!signal.aborted &&
			pool.sources.get(source.session) === source &&
			source.active() &&
			access.rights.value.read &&
			access.rights.value.guard === t.guard;
		if (!valid() || !source.accepts(t, who.signIn)) return error(403);
		if (write) {
			if (request.headers.has("range") || request.headers.get("content-length") !== String(count)) return error(400);
			const bytes = new Uint8Array(count);
			let offset = 0;
			for await (const part of request.body(count)) {
				if (!valid() || !source.accepts(t, who.signIn)) return error(403);
				bytes.set(part, offset);
				offset += part.length;
			}
			if (offset !== count || !valid() || !source.accepts(t, who.signIn)) return error(403);
			source.supply(start, bytes);
			return { kind: "json", value: {}, headers };
		}
		if (request.headers.get("range") !== `bytes=${start}-${start + count - 1}`) return error(416);
		const bytes = await source.read(t, valid, signal);
		if (!valid()) return error(403);
		if (bytes === "busy") return error(429);
		if (!bytes) return error(408);
		return {
			kind: "bytes",
			size: source.recording.size,
			mime: "application/octet-stream",
			headers: { ...headers, ETag: `"${source.id}"` },
			ranges: true,
			async read(offset, length) {
				if (!valid() || offset !== start || length !== count) throw Error("Recording unavailable");
				return bytes;
			},
		};
	}
	const path = music.route("share");
	self.contribute(Http, {
		routes: { [`GET ${path}/:ticket`]: { handler: handle }, [`PUT ${path}/:ticket`]: { handler: handle } },
	});
	return (session: SessionId, room: Room) => {
		let nonce = crypto.randomUUID();
		const current = () => pool.sources.get(session);
		const notify = () => {
			if (!current()) nonce = crypto.randomUUID();
			for (const update of room.listeners) update();
		};
		room.reconcile = () => {
			const source = current();
			if (source && (room.closed || !source.active())) pool.end(source);
		};
		return {
			info(person: PersonId) {
				const source = current();
				return source ? { share: source.view(person) } : { shareNonce: nonce };
			},
			async share(
				input: Publish,
				ctx: Ctx<PiRoamPrincipal>,
				runtime: ServerRuntime,
				tab: string,
				demand: (pages: Demand[]) => void,
			) {
				const who = ctx.principal;
				if (who?.kind !== "person" || !who.signIn || nonce !== input.nonce || current())
					return current() ? "busy" : "denied";
				const { person, signIn } = who;
				const access = await runtime.host.get(Access, { session, person, signIn }, BACKGROUND_CONTEXT);
				const incarnation = ctx.incarnation;
				const valid = () => {
					const rights = access.rights.value;
					return (
						!room.closed &&
						references.value.some(
							(r) =>
								r.params.session === session &&
								r.params.tab === tab &&
								r.incarnation === incarnation &&
								r.principal?.kind === "person" &&
								r.principal.person === person,
						) &&
						rights.read &&
						rights.guard === input.guard &&
						(rights.participant || room.queue.allowViewers) &&
						room.queue.contains(input)
					);
				};
				const release = () => access.release();
				if (
					!valid() ||
					ctx.abortSignal?.aborted ||
					nonce !== input.nonce ||
					room.queue.revision !== input.revision
				) {
					release();
					return "denied";
				}
				const result = pool.start(session, input, { person, signIn, incarnation, valid, release, demand }, notify);
				if (result === "busy" || result === "capacity") release();
				return result;
			},
			unshare(id: string, who: PiRoamPrincipal | undefined, admin: boolean) {
				const source = current();
				if (
					!source ||
					source.id !== id ||
					who?.kind !== "person" ||
					!who.signIn ||
					(!admin && who.person !== source.owner.person)
				)
					return false;
				pool.end(source);
				return true;
			},
			transfer(request: Transfer, who: PiRoamPrincipal | undefined, guard: string, incarnation: string) {
				const source = current();
				if (!source || who?.kind !== "person" || !who.signIn) return "";
				const id = pool.issue(source, request, who.signIn, guard, incarnation);
				return id ? `${path}/${id}` : "";
			},
		};
	};
}
