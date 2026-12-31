import type { FacetSelf, SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { useAction, useHeld, useMe } from "@earendil-works/pi-roam/v1/web";
import { type ItemCall, toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import styles from "../player.module.css";
import type { Player } from "../player.ts";
import { LOCAL_TOOL, LocalControls, type LocalOffer } from "./contract.ts";
import { visibleTap } from "./tap.ts";

type Scope = { session: SessionId; conversation: ConversationKey; person: string };
type Action = Scope & { offer: LocalOffer; apply: (event: Event) => Promise<string> };
const labels = {
	resume: "Resume here",
	pause: "Pause here",
	talk: "Pause to talk here",
	next: "Next here",
	previous: "Previous here",
};
const unavailable = "Control unavailable. Use the player on the listening device.";

export function installLocalControls(self: FacetSelf, player: Player) {
	const actions = new Map<string, Action>();
	const listeners = new Set<() => void>();
	function subscribe(fn: () => void) {
		listeners.add(fn);
		return () => {
			listeners.delete(fn);
		};
	}
	function changed() {
		for (const fn of listeners) fn();
	}
	function Receive({ person, session, conversation, cue }: Scope & { cue: string }) {
		const [tab] = useState(() => crypto.randomUUID());
		const hold = useHeld(LocalControls, { session, conversation, tab }, ["offer"]);
		const receiver = hold.kind === "ready" ? hold.held.plain : undefined;
		const offer = hold.kind === "ready" ? hold.held.data.offer : null;
		const { overlap } = useAction(receiver);
		const live = useRef(false);
		const armed = useRef(false);
		const latest = useRef("");
		useLayoutEffect(() => {
			if (!receiver) return;
			live.current = true;
			if (!armed.current) {
				armed.current = true;
				void overlap((ctx) => receiver.arm({}, ctx));
			}
			return () => {
				live.current = false;
			};
		}, [receiver, overlap]);
		useLayoutEffect(() => {
			if (!receiver || !offer) return;
			const { id, cmd } = offer;
			latest.current = id;
			let used = false;
			const valid = () =>
				live.current &&
				latest.current === id &&
				document.visibilityState === "visible" &&
				player.localCue(person, session) === cue;
			const action: Action = {
				session,
				person,
				conversation,
				offer,
				async apply(event) {
					if (used || actions.get(id) !== action || !event.isTrusted || event.type !== "click" || !valid())
						return unavailable;
					const issue = player.localIssue(cmd);
					if (issue) return issue;
					used = true;
					return (
						(await visibleTap(
							window,
							document,
							async () => {
								const result = await overlap((ctx) => receiver.claim(offer, ctx));
								return result.kind === "done" && result.value;
							},
							() => {
								if (!valid()) return unavailable;
								if (
									(cmd === "resume" || cmd === "next" || cmd === "previous") &&
									navigator.userActivation?.isActive === false
								)
									return "Tap the control in the music player to continue.";
								return player.localAction(person, session, cue, cmd)
									? ""
									: "The player changed or declined the action. Check the music player.";
							},
						)) ?? unavailable
					);
				},
			};
			actions.set(id, action);
			changed();
			return () => {
				if (actions.get(id) === action) {
					actions.delete(id);
					changed();
				}
			};
		}, [receiver, offer, session, conversation, person, cue, overlap, player]);
		return null;
	}
	function Card({ id, session }: { id: string; session: SessionId }) {
		const me = useMe();
		const action = useSyncExternalStore(subscribe, () => actions.get(id));
		const [note, setNote] = useState<string>();
		if (note !== undefined) return note ? <output>{note}</output> : null;
		if (!action || action.session !== session || me?.kind !== "person" || action.person !== me.person)
			return <small>{unavailable}</small>;
		const issue = player.localIssue(action.offer.cmd);
		if (issue) return <small>{issue}</small>;
		return (
			<section data-local-transport="" aria-label="This device" className={styles.panel}>
				<button
					type="button"
					onClick={async (event) => {
						if (!event.nativeEvent.isTrusted) return;
						setNote("Checking…");
						setNote(await action.apply(event.nativeEvent));
					}}
				>
					{labels[action.offer.cmd]}
				</button>
				<small>
					{player.listener
						? "Leaves the session player on this device only."
						: "One action on this device. No library access granted."}
				</small>
			</section>
		);
	}
	function Item({ call }: { call: ItemCall }) {
		const details = call.details;
		if (
			call.status !== "done" ||
			!details ||
			typeof details !== "object" ||
			Array.isArray(details) ||
			typeof details.card !== "string"
		)
			return null;
		return <Card key={details.card} id={details.card} session={call.session} />;
	}
	toolCard(self, LOCAL_TOOL, { standalone: true, item: Item });
	return function LocalReceiver(scope: Scope) {
		const cue = player.localCue(scope.person, scope.session);
		return cue ? (
			<Receive key={JSON.stringify([scope.person, scope.session, scope.conversation, cue])} {...scope} cue={cue} />
		) : null;
	};
}
