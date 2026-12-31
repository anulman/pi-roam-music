import { type FacetSelf, type PersonId, type SessionId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { PageConnection, useAction, useHost } from "@earendil-works/pi-roam/v1/web";
import { usePaneShown } from "@earendil-works/pi-roam/v1/web/layout";
import * as sessions from "@earendil-works/pi-roam/v1/web/sessions";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useSyncExternalStore } from "react";
import type { AccessPanel } from "./commands/web.tsx";
import { type Action, Attachment, Origin } from "./origin.ts";
import type { Player } from "./player.ts";

const visible = () => document.visibilityState === "visible";
function visibility(change: () => void) {
	document.addEventListener("visibilitychange", change);
	return () => document.removeEventListener("visibilitychange", change);
}

// Neither an existing grant nor a delivery to this document can substitute for the original cue and attachment.
export function stamp(
	player: Player,
	person: PersonId,
	session: SessionId,
	page: string,
	device: { attachment: string; valid(): boolean },
	grant: () => string | undefined,
) {
	const cue = player.localCue(person, session);
	if (!cue) return;
	const tab = grant();
	const start = performance.now();
	const expires = Date.now() + 15000;
	let used = false;
	return {
		hint: { page, nonce: crypto.randomUUID(), attachment: device.attachment, ...(tab && { grant: tab }) },
		apply(action: Action) {
			if (used) return false;
			used = true;
			return (
				Date.now() < expires &&
				performance.now() - start < 15000 &&
				device.valid() &&
				grant() === tab &&
				player.localAction(person, session, cue, action, !!tab)
			);
		},
	};
}
type Pending = ReturnType<typeof stamp>;
type Endpoint = { capture?: () => Pending };

export function installOrigin(self: FacetSelf, player: Player, panel: AccessPanel) {
	const endpoints = new Set<Endpoint>();
	let latest: Pending;
	const send = Reflect.get(sessions, "SendProvenance");
	if (send)
		self.contribute(send, () => {
			latest = undefined;
			if (endpoints.size !== 1) return;
			latest = endpoints.values().next().value?.capture?.();
			return latest?.hint;
		});
	return function useOrigin(person: PersonId, where: ComposerButtonProps["where"], connected: boolean) {
		const host = useHost();
		const shown = usePaneShown();
		const active = useSyncExternalStore(visibility, visible, () => false);
		const { session, conversation } = where;
		const { overlap } = useAction();
		useLayoutEffect(() => {
			if (!send || !connected || !shown || !active || !host.usableRegistry(Attachment)) return;
			const endpoint: Endpoint = {};
			latest = undefined;
			endpoints.add(endpoint);
			const stop = new AbortController();
			const cancel = () => {
				stop.abort();
				latest = undefined;
			};
			window.addEventListener("pagehide", cancel, { signal: stop.signal });
			document.addEventListener("visibilitychange", cancel, { signal: stop.signal });
			const live = () =>
				endpoints.size === 1 &&
				endpoints.has(endpoint) &&
				!stop.signal.aborted &&
				visible() &&
				host.usableRegistry(PageConnection)?.value === "connected";
			const grant = () => {
				const view = panel.read();
				return view?.person === person && view.session === session && view.conversation === conversation
					? view.grant()
					: undefined;
			};
			if (session && conversation)
				void overlap(async (parent) => {
					const page = crypto.randomUUID();
					const ctx = withAbortSignal(stop.signal, parent);
					const ref = await host.get(Origin, { session, conversation, page }, ctx);
					try {
						while (!stop.signal.aborted) {
							const listener = crypto.randomUUID();
							endpoint.capture = () => {
								if (!live()) return;
								const device = host.usableRegistry(Attachment)?.value.current(session, person);
								if (device) return stamp(player, person, session, page, device, grant);
							};
							const reply = await ref.listen({ listener }, ctx);
							delete endpoint.capture;
							if (!reply || stop.signal.aborted) return;
							const pending = latest;
							const matched = pending?.hint.page === page && pending.hint.nonce === reply.nonce;
							if (matched) latest = undefined;
							const ok = matched && live() && pending.apply(reply.action);
							if (!(await ref.receipt({ listener, id: reply.id, ok }, ctx))) return;
						}
					} finally {
						delete endpoint.capture;
						ref.release();
					}
				});
			return () => {
				cancel();
				endpoints.delete(endpoint);
			};
		}, [connected, active, shown, host, session, conversation, person, overlap, player, panel]);
	};
}
