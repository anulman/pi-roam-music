import {
	allow,
	type Context,
	constant,
	deny,
	type FacetHost,
	forbidden,
	type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import { callerKey, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { type Dispatch, type Offer, Origin, OriginDispatch } from "./origin.ts";

type ReturnAddress = { deliver: (offer: Offer, ctx: Context, grant?: string) => Promise<boolean>; cancel: () => void };
function route(...parts: string[]) {
	return JSON.stringify(parts);
}
export function serveOrigin(
	host: FacetHost<PiRoamPrincipal>,
	granted: (
		session: string,
		conversation: string,
		person: string,
		signIn: string,
		incarnation: string,
		tab: string,
	) => boolean,
) {
	const refs = host.references(Origin);
	const routes = new Map<string, ReturnAddress>();
	host.serve(
		Origin,
		({ session, conversation, page }, who, _admitted, self) => {
			if (who.kind !== "person" || !who.signIn) throw forbidden("Sign in first");
			const { person, signIn } = who;
			const key = route(session, conversation, person, signIn, page);
			const rows = self.liveQuery(
				self.get(SignIns, {}).rows.ofPersonByLastUse,
				{ person },
				{ first: Number.MAX_SAFE_INTEGER },
			);
			const access = self.get(SessionAccess, { session, callerKey: callerKey(who) }).answer;
			let current:
				| { agent: string; incarnation: string; listener: string; id?: string; finish: (ok: boolean) => void }
				| undefined;
			function valid() {
				return (
					current !== undefined &&
					access.value?.agentThing === current.agent &&
					access.value.ticks.includes("send") &&
					rows.value.rows.some((row) => row.signIn === signIn) &&
					refs.value.some(
						(r) =>
							r.params.session === session &&
							r.params.conversation === conversation &&
							r.params.page === page &&
							r.incarnation === current?.incarnation &&
							r.principal?.kind === "person" &&
							r.principal.person === person &&
							r.principal.signIn === signIn,
					)
				);
			}
			const close = () => current?.finish(false);
			self.open(async () => {}, close);
			const recheck = () => {
				if (!valid()) close();
			};
			self.on(access, recheck);
			self.on(rows, recheck);
			self.on(refs, recheck);
			async function listen(
				listener: string,
				ctx: Context & { principal?: PiRoamPrincipal; incarnation: string },
				supportsSeek: boolean,
			) {
				const agent = access.value?.agentThing;
				if (
					ctx.principal?.kind !== "person" ||
					ctx.principal.signIn !== signIn ||
					!agent ||
					!access.value?.ticks.includes("send") ||
					ctx.abortSignal?.aborted
				)
					return null;
				const other = routes.get(key);
				if (other) {
					other.cancel();
					return null;
				}
				const response = Promise.withResolvers<Offer | null>();
				const ack = Promise.withResolvers<boolean>();
				let timer: ReturnType<typeof setTimeout> | undefined;
				function cancel() {
					finish(false);
				}
				function finish(ok: boolean) {
					if (routes.get(key) !== address) return;
					routes.delete(key);
					current = undefined;
					clearTimeout(timer);
					ctx.abortSignal?.removeEventListener("abort", cancel);
					response.resolve(null);
					ack.resolve(ok);
				}
				const address: ReturnAddress = {
					cancel,
					deliver: async (offer, tool, grant) => {
						if (!current || current.id || !valid() || ctx.abortSignal?.aborted || tool.abortSignal?.aborted) {
							cancel();
							return false;
						}
						if (
							(offer.action === "next" || offer.action === "previous") &&
							(!grant || !granted(session, conversation, person, signIn, ctx.incarnation, grant))
						)
							return false;
						if (!supportsSeek && typeof offer.action !== "string") return false;
						current.id = offer.id;
						timer = setTimeout(cancel, 3000);
						tool.abortSignal?.addEventListener("abort", cancel, { once: true });
						response.resolve(offer);
						try {
							return await ack.promise;
						} finally {
							tool.abortSignal?.removeEventListener("abort", cancel);
						}
					},
				};
				current = { agent, incarnation: ctx.incarnation, listener, finish };
				routes.set(key, address);
				ctx.abortSignal?.addEventListener("abort", cancel, { once: true });
				try {
					return await response.promise;
				} finally {
					ctx.abortSignal?.removeEventListener("abort", cancel);
				}
			}
			return {
				listen: async ({ listener }, ctx) => {
					const offer = await listen(listener, ctx, false);
					return offer && typeof offer.action === "string" ? { ...offer, action: offer.action } : null;
				},
				listenWithSeek: ({ listener }, ctx) => listen(listener, ctx, true),
				receipt: async ({ listener, id, ok }, ctx) => {
					if (
						!current ||
						current.incarnation !== ctx.incarnation ||
						ctx.principal?.kind !== "person" ||
						ctx.principal.signIn !== signIn ||
						current.listener !== listener ||
						current.id !== id ||
						!valid()
					)
						return false;
					current.finish(ok);
					return true;
				},
			};
		},
		{
			accepts: { 1: {} },
			admit: ({ session }, who, self) => {
				if (who.kind !== "person" || !who.signIn) return constant(deny("Sign in first"));
				const access = self.get(SessionAccess, { session, callerKey: callerKey(who) }).answer;
				return self.derive([access], ([v]) => (v?.ticks.includes("send") ? allow({}) : deny("Send required")));
			},
		},
	);
	host.serve(
		OriginDispatch,
		(_params, _principal, { session }) => {
			const send = async ({ conversation, person, signIn, page, nonce, action, grant }: Dispatch, ctx: Context) => {
				const target = routes.get(route(session, conversation, person, signIn, page));
				return target ? target.deliver({ nonce, action, id: crypto.randomUUID() }, ctx, grant) : false;
			};
			return { send, seek: send };
		},
		{
			accepts: { 1: {} },
			admit: (_params, who) =>
				constant(who.kind === "worker" ? allow({ session: who.session }) : deny("Session workers only")),
		},
	);
}
