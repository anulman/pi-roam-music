import {
	allow,
	type Ctx,
	checkValue,
	constant,
	contribute,
	deny,
	type FacetHost,
	type FacetSelf,
	forbidden,
	PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import { Http, type HttpRequest, type HttpResponse } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import type { LibraryBackend, LibraryCore } from "./library-backend.ts";
import { type LocalDemand, type LocalEntry, LocalFolder, localLimit } from "./library-local.ts";
import { LocalRelay, validEntries } from "./library-local-relay.ts";
import { music } from "./plugin.ts";

export function serveLocal(host: FacetHost<PiRoamPrincipal>, _self: FacetSelf, core: LibraryCore): LibraryBackend {
	const relay = new LocalRelay();
	const references = host.references(LocalFolder);
	const headers = { "Cache-Control": "private, no-store" };
	async function upload(request: HttpRequest, ctx: Ctx): Promise<HttpResponse> {
		const denied: HttpResponse = { kind: "error", status: 403, headers };
		if (checkValue(PiRoamPrincipal, ctx.principal) !== undefined) return denied;
		const who = ctx.principal as PiRoamPrincipal;
		if (
			who.kind !== "person" ||
			!who.signIn ||
			!ctx.abortSignal ||
			request.method !== "PUT" ||
			request.query.size ||
			!request.headers.has("authorization") ||
			request.headers.has("content-encoding") ||
			request.headers.has("range")
		)
			return denied;
		const ok = await relay.upload(
			who.person,
			who.signIn,
			request.params.request,
			request.headers.get("content-length"),
			(limit) => request.body(limit),
			ctx.abortSignal,
		);
		return ok ? { kind: "json", value: {}, headers } : denied;
	}
	contribute(host, music.id("local-http"), (self) =>
		self.contribute(Http, { routes: { [`PUT ${music.route("library-local")}/:request`]: { handler: upload } } }),
	);
	let reservations = 0;
	host.serve(
		LocalFolder,
		({ tab }, who, _, live) => {
			if (who.kind !== "person" || !who.signIn) throw forbidden("Sign in required");
			const owner = who.person;
			const logins = live.liveQuery(
				live.get(SignIns, {}).rows.ofPersonByLastUse,
				{ person: owner },
				{ first: Number.MAX_SAFE_INTEGER },
			);
			const demand = live.writable<LocalDemand[]>([]);
			const serving = live.writable("");
			let lifetime: AbortSignal | undefined;
			let draft:
				| {
						stage: string;
						signIn: string;
						incarnation: string;
						entries: LocalEntry[];
						timer: ReturnType<typeof setTimeout>;
				  }
				| undefined;
			let connecting = false;
			let active = "";
			const current = (signIn: string, incarnation: string) =>
				!lifetime?.aborted &&
				logins.value.rows.some((row) => row.signIn === signIn) &&
				references.value.some(
					(r) =>
						r.params.tab === tab &&
						r.incarnation === incarnation &&
						r.principal?.kind === "person" &&
						r.principal.person === owner,
				);
			const discard = () => {
				if (!draft) return;
				clearTimeout(draft.timer);
				draft = undefined;
				reservations--;
			};
			const check = () => {
				if (draft && !current(draft.signIn, draft.incarnation)) discard();
				const id = active;
				if (id && !relay.online(id)) relay.close(id);
			};
			live.on(references, check);
			live.on(logins, check);
			live.open(
				async (ctx) => {
					lifetime = ctx.abortSignal;
					return true;
				},
				() => {
					discard();
					if (active) relay.close(active);
				},
			);
			return {
				serving: live.derive([serving], ([value]) => value),
				demand: live.derive([demand], ([pages]) => pages),
				batch: async ({ stage, offset, entries }, ctx) => {
					const person = ctx.principal;
					if (
						person?.kind !== "person" ||
						person.person !== owner ||
						person.signIn !== who.signIn ||
						!person.signIn ||
						!current(person.signIn, ctx.incarnation) ||
						connecting ||
						serving.value ||
						ctx.abortSignal?.aborted ||
						offset + entries.length > localLimit ||
						!validEntries(entries)
					)
						return false;
					if (offset === 0) {
						discard();
						if (reservations + relay.sources.size >= 16) return false;
						reservations++;
						draft = {
							stage,
							signIn: person.signIn,
							incarnation: ctx.incarnation,
							entries: [],
							timer: setTimeout(discard, 120000),
						};
					}
					if (
						!draft ||
						draft.stage !== stage ||
						draft.signIn !== person.signIn ||
						draft.incarnation !== ctx.incarnation ||
						draft.entries.length !== offset
					)
						return false;
					draft.entries.push(...entries);
					return true;
				},
				connect: async ({ name, stage, total, manifest, reconnect, guard }, ctx) => {
					const person = ctx.principal;
					const pending = draft;
					if (
						person?.kind !== "person" ||
						person.person !== owner ||
						person.signIn !== who.signIn ||
						!pending ||
						connecting ||
						serving.value ||
						pending.stage !== stage ||
						pending.entries.length !== total ||
						pending.signIn !== person.signIn ||
						pending.incarnation !== ctx.incarnation ||
						!validEntries(pending.entries)
					)
						return "";
					const { signIn, incarnation, entries } = pending;
					const valid = () => current(signIn, incarnation);
					const ready = () => draft === pending && valid() && !ctx.abortSignal?.aborted;
					connecting = true;
					try {
						if (!ready()) return "";
						const id =
							reconnect ??
							(await core.create(owner, "local", name, async () => {
								if (!ready()) throw Error("Folder unavailable");
								return manifest;
							}));
						if (
							!id ||
							!ready() ||
							!core.owns(owner, id, "local") ||
							core.binding(id) !== manifest ||
							(reconnect && core.guard(id) !== guard) ||
							relay.sources.has(id)
						)
							return "";
						relay.sources.set(id, {
							owner,
							signIn,
							entries,
							valid: () => valid() && core.owns(owner, id, "local"),
							notify: (pages) => {
								if (!lifetime?.aborted) demand.set(pages);
							},
							close: () => {
								active = "";
								if (!lifetime?.aborted) {
									serving.set("");
									demand.set([]);
								}
								core.changed(id);
							},
						});
						active = id;
						serving.set(id);
						core.changed(id);
						return id;
					} catch {
						return "";
					} finally {
						discard();
						connecting = false;
					}
				},
			};
		},
		{
			untraced: true,
			admit: (_, who) => constant(who.kind === "person" && who.signIn ? allow({}) : deny("Sign in required")),
		},
	);
	return {
		online: (id) => relay.online(id),
		tracks: (id, signal) => relay.tracks(id, signal),
		read: (id, key, start, count, signal) => relay.read(id, key, start, count, signal),
		remove: async (id) => relay.close(id),
	};
}
