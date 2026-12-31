import { join } from "node:path";
import {
	allow,
	BACKGROUND_CONTEXT,
	constant,
	contribute,
	deny,
	type FacetHost,
	type FacetSelf,
	forbidden,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	type Reference,
	type ThingId,
} from "@earendil-works/pi-roam/v1";
import {
	Http,
	OneThing,
	PersonsRemoved,
	RolePersons,
	ServerRuntime,
	thingServer,
} from "@earendil-works/pi-roam/v1/server";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import type { LibraryCore, SourceKind } from "./library-backend.ts";
import { serveCloud } from "./library-cloud-server.ts";
import { Libraries } from "./library-contract.ts";
import { LibraryLedger } from "./library-ledger.ts";
import { serveLocal } from "./library-local-server.ts";
import { Catalog } from "./library-stream.ts";
import { LibraryVault } from "./library-vault.ts";
import { music } from "./plugin.ts";

export function serveLibraries(host: FacetHost<PiRoamPrincipal>, self: FacetSelf) {
	thingServer(host, LibraryVault, { implement: () => ({}) });
	const catalogs = new Map<string, Catalog>();
	let ledger: LibraryLedger | undefined;
	let vault: { thing: ThingId; secrets: Reference<typeof Secrets> } | undefined;
	const listeners = new Set<() => void>();
	const notify = () => {
		for (const update of listeners) update();
	};
	const need = () => {
		if (!ledger) throw Error("Music libraries unavailable");
		return ledger;
	};
	const core: LibraryCore = {
		create: (...args) => need().create(...args),
		owns: (...args) => ledger?.owns(...args) ?? false,
		changed: (id) => ledger?.changed(id),
		guard: (id) => ledger?.guard(id) ?? "",
		binding: (id) => ledger?.binding(id),
	};
	const sources = {
		local: serveLocal(host, self, core),
		dropbox: serveCloud(host, self, core, () => {
			if (!vault) throw Error("Vault unavailable");
			return vault;
		}),
	};
	const online = (kind: SourceKind, id: string) => (kind === "local" || !!vault) && sources[kind].online(id);
	const cleanup = (kind: SourceKind, id: string) => sources[kind].remove(id, BACKGROUND_CONTEXT);
	contribute(host, music.id("library-store"), (watch) => {
		const runtime = watch.registry(ServerRuntime);
		const people = watch.get(RolePersons, { workspace: PI_WORKSPACE }).persons;
		const seed = watch.get(OneThing, { kind: LibraryVault.name }).thing;
		const secrets = watch.get(Secrets, {});
		let generation = 0;
		async function reconcile(thing: ThingId) {
			const ticket = ++generation;
			vault = undefined;
			notify();
			const store = ledger;
			if (!store || !thing) return;
			try {
				await secrets.keepOnly({ thing, tokens: store.tokens() }, BACKGROUND_CONTEXT);
				if (generation === ticket && ledger === store) {
					vault = { thing, secrets };
					notify();
				}
			} catch {
				/* unavailable vault: keep local libraries independent */
			}
		}
		watch.on(seed, ({ value }) => {
			if (ledger) void reconcile(value);
		});
		watch.open(
			async () => {
				const store = new LibraryLedger(
					join(runtime.value.dataDir, "server", "anulman.music-libraries.sqlite"),
					() => people.value,
				);
				ledger = store;
				store.listeners.add(notify);
				void reconcile(seed.value);
				return store;
			},
			(store) => {
				ledger = undefined;
				vault = undefined;
				store.close();
			},
		);
	});
	self.contribute(PersonsRemoved, async (people) => need().forget(people, cleanup));
	contribute(host, music.id("library-http"), (binding) =>
		binding.contribute(Http, {
			routes: {
				[`GET ${music.route("library")}/:catalog/:track`]: {
					handler: async (request, ctx) => {
						const catalog = catalogs.get(request.params.catalog);
						return catalog
							? catalog.handle(request, ctx)
							: { kind: "error", status: 403, headers: { "Cache-Control": "private, no-store" } };
					},
				},
			},
		}),
	);
	host.serve(
		Libraries,
		(_params, who, _, live) => {
			if (who.kind !== "person" || !who.signIn) throw forbidden("Sign in first");
			const { person, signIn } = who;
			const people = live.get(RolePersons, { workspace: PI_WORKSPACE }).persons;
			const rows = live.liveQuery(
				live.get(SignIns, {}).rows.ofPersonByLastUse,
				{ person },
				{ first: Number.MAX_SAFE_INTEGER },
			);
			const pulse = live.writable(0);
			let closed = false;
			let current: Catalog | undefined;
			const signed = () =>
				!closed && rows.value.rows.some((row) => row.signIn === signIn) && !!ledger?.active(person);
			const allowed = (caller: PiRoamPrincipal | undefined) =>
				caller?.kind === "person" && caller.person === person && caller.signIn === signIn && signed();
			const clear = () => {
				if (!current) return;
				catalogs.delete(current.catalog);
				current.close();
				current = undefined;
			};
			const recheck = () => {
				if (current && !current.valid()) clear();
			};
			live.on(rows, recheck);
			live.on(people, recheck);
			live.open(
				async () => {
					const update = () => {
						if (!closed) {
							recheck();
							pulse.set(pulse.value + 1);
						}
					};
					listeners.add(update);
					return update;
				},
				(update) => {
					closed = true;
					listeners.delete(update);
					clear();
				},
			);
			return {
				libraries: live.derive([pulse, rows, people], () => (signed() ? need().list(person, online) : [])),
				retire: async ({ catalog }, ctx) => {
					if (!allowed(ctx.principal) || current?.catalog !== catalog) return false;
					clear();
					return true;
				},
				grant: async ({ id, guard, person: target, allow }, ctx) =>
					allowed(ctx.principal) && need().grant(person, id, guard, target, allow),
				remove: async ({ id, guard }, ctx) => {
					try {
						return allowed(ctx.principal) && (await need().remove(person, id, guard, cleanup));
					} catch {
						return false;
					}
				},
				browse: async ({ id, epoch, catalog, offset }, ctx) => {
					const kind = allowed(ctx.principal) && ledger?.accessible(person, id, epoch);
					if (!kind || !online(kind, id)) return null;
					if (catalog)
						return current?.catalog === catalog && current.viewer.id === id && current.viewer.epoch === epoch
							? current.page(offset)
							: null;
					if (offset) return null;
					clear();
					if (catalogs.size >= 32 || [...catalogs.values()].filter((c) => c.viewer.person === person).length >= 8)
						return null;
					const valid = () => signed() && ledger?.accessible(person, id, epoch) === kind && online(kind, id);
					const opened = new Catalog(sources[kind], { person, signIn, id, epoch, valid });
					current = opened;
					catalogs.set(opened.catalog, opened);
					try {
						if (await opened.load(ctx)) return opened.page(0);
					} catch {
						/* Avoid provider details on the wire. */
					}
					if (current === opened) clear();
					return null;
				},
			};
		},
		{
			untraced: true,
			admit: (_params, who) => constant(who.kind === "person" && who.signIn ? allow({}) : deny("Sign in first")),
		},
	);
}
