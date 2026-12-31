import { allow, constant, deny, type FacetHost, forbidden, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { callerKey, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { LocalControls, type LocalOffer } from "./contract.ts";

type Page = { publish(next: LocalOffer | null): void };
const key = (session: string, conversation: string, person: string) => JSON.stringify([session, conversation, person]);
export function localControls(host: FacetHost<PiRoamPrincipal>) {
	const references = host.references(LocalControls);
	const pages = new Map<string, Set<Page>>();
	host.serve(
		LocalControls,
		({ session, conversation, tab }, who, _, live) => {
			if (who.kind !== "person") throw forbidden("Session members only");
			const { person } = who;
			const scope = key(session, conversation, person);
			const access = live.get(SessionAccess, { session, callerKey: callerKey(who) }).answer;
			const rows = live.liveQuery(
				live.get(SignIns, {}).rows.ofPersonByLastUse,
				{ person },
				{ first: Number.MAX_SAFE_INTEGER },
			);
			const offer = live.writable<LocalOffer | null>(null);
			let owner: { signIn: string; incarnation: string; agent: string } | undefined;
			let until = 0;
			let timer: ReturnType<typeof setTimeout> | undefined;
			const valid = () =>
				access.value?.ticks.includes("send") &&
				access.value.agentThing === owner?.agent &&
				rows.value.rows.some((row) => row.signIn === owner?.signIn) &&
				references.value.some(
					(r) =>
						r.params.session === session &&
						r.params.conversation === conversation &&
						r.params.tab === tab &&
						r.incarnation === owner?.incarnation &&
						r.principal?.kind === "person" &&
						r.principal.person === person,
				);
			const page: Page = {
				publish(next) {
					clearTimeout(timer);
					if (next && !valid()) return;
					until = next ? performance.now() + 30000 : 0;
					offer.set(next);
					if (next) timer = setTimeout(() => page.publish(null), 30000);
				},
			};
			function detach() {
				clearTimeout(timer);
				const group = pages.get(scope);
				if (group?.delete(page) && !group.size) pages.delete(scope);
			}
			live.open(async ({ abortSignal }) => {
				abortSignal?.addEventListener("abort", detach, { once: true });
			}, detach);
			function recheck() {
				if (owner && !valid()) {
					page.publish(null);
					detach();
				}
			}
			live.on(rows, recheck);
			live.on(access, recheck);
			live.on(references, recheck);
			return {
				offer: live.derive([offer], ([value]) => value),
				arm: async (_, ctx) => {
					const caller = ctx.principal;
					if (
						owner ||
						!access.value ||
						caller?.kind !== "person" ||
						!caller.signIn ||
						caller.person !== person ||
						ctx.abortSignal?.aborted
					)
						return false;
					owner = { signIn: caller.signIn, incarnation: ctx.incarnation, agent: access.value.agentThing };
					if (!valid()) return false;
					const group = pages.get(scope) ?? new Set<Page>();
					for (const peer of group) peer.publish(null);
					group.add(page);
					pages.set(scope, group);
					return true;
				},
				claim: async ({ id, cmd }, ctx) => {
					const caller = ctx.principal,
						group = pages.get(scope);
					if (
						!owner ||
						caller?.kind !== "person" ||
						caller.person !== person ||
						caller.signIn !== owner.signIn ||
						ctx.incarnation !== owner.incarnation ||
						ctx.abortSignal?.aborted ||
						!valid() ||
						group?.size !== 1 ||
						!group.has(page) ||
						offer.value?.id !== id ||
						offer.value.cmd !== cmd ||
						performance.now() >= until
					)
						return false;
					page.publish(null);
					return true;
				},
			};
		},
		{
			admit: ({ session }, who, live) => {
				if (who.kind !== "person") return constant(deny("Session members only"));
				const rights = live.get(SessionAccess, { session, callerKey: callerKey(who) }).answer;
				return live.derive([rights], ([r]) =>
					r?.ticks.includes("send") ? allow({}) : deny("Chat access required"),
				);
			},
		},
	);
	return {
		request(session: string, conversation: string, person: string, cmd: LocalOffer["cmd"]) {
			const id = crypto.randomUUID();
			const group = pages.get(key(session, conversation, person));
			if (group?.size === 1) for (const page of group) page.publish({ id, cmd });
			return { card: id };
		},
		clear(session: string, conversation: string, person: string) {
			for (const page of pages.get(key(session, conversation, person)) ?? []) page.publish(null);
		},
	};
}
