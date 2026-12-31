import {
	allow,
	type Context,
	constant,
	deny,
	type FacetHost,
	type FacetSelf,
	forbidden,
	type PiRoamPrincipal,
	type Reference,
	type ThingId,
} from "@earendil-works/pi-roam/v1";
import { type Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import type { LibraryBackend, LibraryCore } from "./library-backend.ts";
import { CloudConnection } from "./library-cloud.ts";
import { begin, type Connection, dropbox } from "./library-cloud-provider.ts";

function deadline(ctx: Context, signal?: AbortSignal) {
	const signals = [AbortSignal.timeout(60000)];
	if (ctx.abortSignal) signals.push(ctx.abortSignal);
	if (signal) signals.push(signal);
	return AbortSignal.any(signals);
}
type Vault = () => { thing: ThingId; secrets: Reference<typeof Secrets> };
export function serveCloud(
	host: FacetHost<PiRoamPrincipal>,
	_self: FacetSelf,
	core: LibraryCore,
	vault: Vault,
): LibraryBackend {
	const provider = dropbox(fetch);
	host.serve(
		CloudConnection,
		(_params, who, _, live) => {
			if (who.kind !== "person" || !who.signIn) throw forbidden("Sign in first");
			const rows = live.liveQuery(
				live.get(SignIns, {}).rows.ofPersonByLastUse,
				{ person: who.person },
				{ first: Number.MAX_SAFE_INTEGER },
			);
			const signed = () => rows.value.rows.some((row) => row.signIn === who.signIn);
			const caller = (p: PiRoamPrincipal | undefined) =>
				p?.kind === "person" && p.person === who.person && p.signIn === who.signIn && signed();
			const disconnected = new AbortController();
			live.on(rows, () => {
				if (!signed()) disconnected.abort();
			});
			let pending: { attempt: ReturnType<typeof begin>; name: string; page: string; expires: number } | undefined;
			let saving = false;
			return {
				start: async ({ name, client, folder }, ctx) => {
					if (saving || !caller(ctx.principal)) return null;
					pending = undefined;
					try {
						vault();
						const attempt = begin(client, folder);
						pending = { attempt, name, page: ctx.incarnation, expires: Date.now() + 600000 };
						return attempt.url;
					} catch {
						return null;
					}
				},
				finish: async ({ code, appFolder }, ctx) => {
					const current = pending;
					if (!caller(ctx.principal) || !appFolder || !current || ctx.incarnation !== current.page || saving)
						return null;
					pending = undefined;
					if (Date.now() > current.expires) return null;
					saving = true;
					try {
						const { thing, secrets } = vault();
						const signal = deadline(ctx, disconnected.signal);
						return await core.create(who.person, "dropbox", current.name, async (library) => {
							const grant = await provider.connect(library, current.attempt, code, signal);
							signal.throwIfAborted();
							if (!signed()) throw new Error();
							const value = new TextEncoder().encode(JSON.stringify(grant));
							try {
								const token = await secrets.put({ thing, value }, ctx);
								signal.throwIfAborted();
								if (!signed()) throw new Error();
								return token;
							} finally {
								value.fill(0);
							}
						});
					} catch {
						return null;
					} finally {
						saving = false;
					}
				},
			};
		},
		{
			admit: (_params, who) =>
				constant(who.kind === "person" && who.signIn ? allow({}) : deny("Personal settings only")),
			untraced: true,
		},
	);

	async function use<T>(
		library: string,
		signal: AbortSignal,
		ctx: Context,
		fn: (grant: Connection, active: AbortSignal) => Promise<T>,
	) {
		const active = deadline(ctx, signal);
		try {
			active.throwIfAborted();
			const { thing, secrets } = vault();
			const token = core.binding(library);
			if (!token) throw new Error();
			return await withSecret(
				secrets,
				{ thing, token },
				async (bytes) => {
					const grant: Connection = JSON.parse(new TextDecoder().decode(bytes));
					if (grant.library !== library) throw new Error();
					active.throwIfAborted();
					const result = await fn(grant, active);
					active.throwIfAborted();
					if (core.binding(library) !== token) throw new Error();
					return result;
				},
				ctx,
			);
		} catch {
			throw new Error("Dropbox unavailable");
		}
	}
	return {
		online: (id) => !!core.binding(id),
		tracks: (id, signal, ctx) => use(id, signal, ctx, provider.tracks),
		read: (id, key, start, count, signal, ctx) =>
			use(id, signal, ctx, (grant, active) => provider.read(grant, key, start, count, active)),
		async remove(id, ctx) {
			provider.forget(id);
			const token = core.binding(id);
			if (token) {
				const { thing, secrets } = vault();
				await secrets.remove({ thing, token }, ctx);
			}
		},
	};
}
