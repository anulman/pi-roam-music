import { checkValue, type FacetSelf, SessionId } from "@earendil-works/pi-roam/v1";
import { useAction, useHeld, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { type ItemCall, toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import { type MouseEvent, useState } from "react";
import { isPolicy, JUKE_TOOL, JukeDecision, type JukeProposal } from "./jukebox.ts";

type Route = { from: SessionId; to: SessionId };
function label(action: JukeProposal) {
	switch (action.op) {
		case "allow-viewers":
			return "Allow viewers to manage music";
		case "restrict-viewers":
			return "Limit viewers to listening";
		case "stop":
			return "Stop for everyone";
		case "reset":
			return "Reset to start";
		case "next":
			return "Next";
		case "previous":
			return "Previous";
		case "seek":
			return `Seek to ${(action.pos ?? 0) / 1000} seconds`;
	}
}
function Controls({ from, to, card, idle }: { card: string; idle?: boolean } & Route) {
	const session = useWorkspace(to, ["info"]);
	const held = useHeld(JukeDecision, { from, to, card }, ["action", "allowed", "revision", "epoch"]);
	const ref = held.kind === "ready" ? held.held.plain : undefined;
	const data = held.kind === "ready" ? held.held.data : undefined;
	const { pending, run } = useAction(ref);
	const [note, status] = useState("");
	const [answered, mark] = useState(false);
	if (answered) return <output>{note}</output>;
	if (!data?.allowed || !ref || session.kind !== "ready" || (card && !data.action))
		return card ? <small>Session jukebox · Request unavailable</small> : null;
	const target = session.held.data.info;
	const send = async (event: MouseEvent, action: JukeProposal | null) => {
		if (!event.isTrusted || pending || document.visibilityState !== "visible") return;
		const result = card
			? await run((ctx) => ref.answer({ approve: !!action }, ctx))
			: action && !isPolicy(action)
				? await run((ctx) => ref.direct({ action, revision: data.revision, epoch: data.epoch }, ctx))
				: undefined;
		if (!result) return;
		status(
			result.kind !== "done"
				? "Not confirmed. Check the jukebox."
				: !result.value
					? "Request unavailable."
					: action
						? "Updated."
						: "Declined.",
		);
		if (card) mark(true);
	};
	return (
		<section aria-label="Session jukebox controls" data-jukebox-remote="">
			{card && (
				<strong>
					Jukebox · {target.name} ({to.slice(-6)})
				</strong>
			)}
			{data.action ? (
				<>
					<button type="button" disabled={pending} onClick={(e) => send(e, data.action)}>
						Approve: {label(data.action)}
					</button>
					<button type="button" disabled={pending} onClick={(e) => send(e, null)}>
						Decline
					</button>
				</>
			) : (
				(["previous", "next", "stop", "reset"] as const)
					.filter((op) => op !== "reset" || idle)
					.map((op) => (
						<button type="button" key={op} disabled={pending} onClick={(e) => send(e, { op })}>
							{label({ op })}
						</button>
					))
			)}
			<output>{note}</output>
		</section>
	);
}
export function RemoteControls({ from, to, idle }: Route & { idle: boolean }) {
	return <Controls key={`${from}:${to}`} from={from} to={to} idle={idle} card="" />;
}
export function installJukeboxCard(self: FacetSelf) {
	function Item({ call }: { call: ItemCall }) {
		const d = call.details;
		const to = call.args.kind === "object" ? (call.args.value.to ?? call.session) : undefined;
		if (
			call.status !== "done" ||
			!d ||
			typeof d !== "object" ||
			Array.isArray(d) ||
			typeof d.card !== "string" ||
			d.card.length !== 36 ||
			checkValue(SessionId, to) !== undefined
		)
			return null;
		return <Controls key={d.card} from={call.session} to={to as SessionId} card={d.card} />;
	}
	toolCard(self, JUKE_TOOL, { standalone: true, item: Item });
}
