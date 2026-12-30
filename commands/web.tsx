import { checkValue, type SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { authorizePlayCard } from "../play-card.ts";
import type { Player } from "../player.ts";
import { parseReply } from "./access.ts";
import { issue, matches, type Receipt } from "./consent.ts";
import { Control, MusicReceiver, type Request } from "./contract.ts";
import { ForgetAccess, useSavedAccess } from "./saved.tsx";
import { pairingSlot } from "./slot.ts";

const slot = pairingSlot();
export class AccessPanel {
	#views = new Map<object, { person: string; body: ReactNode }>();
	#listeners = new Set<() => void>();
	subscribe = (fn: () => void) => {
		this.#listeners.add(fn);
		return () => {
			this.#listeners.delete(fn);
		};
	};
	read = () => (this.#views.size === 1 ? this.#views.values().next().value : undefined);
	show(person: string, body: ReactNode) {
		const key = {};
		this.#views.set(key, { person, body });
		for (const fn of this.#listeners) fn();
		return () => {
			this.#views.delete(key);
			for (const fn of this.#listeners) fn();
		};
	}
}
export function AccessSettings({ panel, person }: { panel: AccessPanel; person: string }) {
	const view = useSyncExternalStore(panel.subscribe, panel.read);
	return view?.person === person ? (
		<section data-music-access="">
			<h3>Access for this chat</h3>
			{view.body}
		</section>
	) : (
		<ForgetAccess person={person} />
	);
}
type Props = {
	connected: boolean;
	player: Player;
	panel: AccessPanel;
	session: SessionId;
	conversation: ConversationKey;
	person: string;
	library?: string;
};
type Binding = { tab: string; intent: "once" } | { tab: string; intent: "remember" | "restore"; receipt: Receipt };
export function CommandControls(props: Props) {
	return <Scope key={JSON.stringify([props.person, props.session, props.conversation, props.library])} {...props} />;
}
type Confirmed = Receipt & { guard: string };
function Scope(props: Props) {
	const { player, person, library, conversation, session } = props;
	const epoch = useSyncExternalStore(player.subscribe, player.epoch);
	const { local } = useSavedAccess(person);
	const remembered = useRef<Confirmed | undefined>(undefined);
	const drop = useCallback(() => {
		if (!remembered.current) return;
		remembered.current = undefined;
		player.revokeAccess();
	}, [player]);
	useLayoutEffect(() => {
		const remove = local.subscribe(() => {
			const saved = local.read();
			if (
				saved?.id !== remembered.current?.id ||
				saved?.browser !== remembered.current?.browser ||
				!matches(saved, { person, library, conversation, session })
			)
				drop();
		});
		return () => {
			remove();
			drop();
		};
	}, [local, drop, person, library, conversation, session]);
	return props.connected ? <Pair key={epoch} {...props} epoch={epoch} remembered={remembered} /> : null;
}
function Pair(props: Props & { epoch: number; remembered: { current: Confirmed | undefined } }) {
	const { session, conversation, person, library, player, epoch, remembered } = props;
	const { control, revokeAccess } = player;
	const { saved, ready, local, forget, error } = useSavedAccess(person);
	const [binding, setBinding] = useState<Binding>();
	const [note, setNote] = useState("");
	const [remember, setRemember] = useState(false);
	const [paired, setPaired] = useState(false);
	const tab = binding?.tab;
	const hold = useHeld(MusicReceiver, tab ? { session, conversation, tab } : undefined, [
		"pending",
		"revoked",
		"guard",
	]);
	const active = hold.kind === "ready" ? hold.held.plain : undefined;
	const data = hold.kind === "ready" ? hold.held.data : undefined;
	const pending = data?.pending;
	const guard = data?.guard;
	const revoked =
		data?.revoked || (!!data && (!guard || (!!remembered.current && remembered.current.guard !== guard)));
	const { overlap } = useAction(active);
	const attempted = useRef(false);
	const last = useRef("");
	const connected = useRef(false);
	const release = useCallback(() => {
		if (connected.current || remembered.current) revokeAccess();
		remembered.current = undefined;
		connected.current = false;
		setPaired(false);
		setBinding(undefined);
		setRemember(false);
	}, [revokeAccess, remembered]);
	const eligible = matches(saved, props);
	const devices = useSyncExternalStore(player.subscribe, player.devices);
	useLayoutEffect(() => {
		if (!devices || !binding || !paired || !active || revoked) return;
		return authorizePlayCard(
			player,
			devices,
			{ session, conversation },
			() =>
				connected.current &&
				slot.owns(binding.tab) &&
				(binding.intent === "once" || local.read()?.id === binding.receipt.id),
		);
	}, [devices, binding, paired, active, revoked, local, player, session, conversation]);
	useLayoutEffect(() => {
		if (!ready || attempted.current) return;
		attempted.current = true;
		if (
			remembered.current &&
			(!eligible ||
				!slot.free() ||
				saved?.id !== remembered.current.id ||
				saved.browser !== remembered.current.browser)
		)
			release();
		if (!binding && saved && eligible && slot.free())
			setBinding({ tab: crypto.randomUUID(), intent: "restore", receipt: saved });
	}, [binding, ready, saved, eligible, remembered, release]);
	useLayoutEffect(() => {
		if (!tab) return;
		slot.acquire(tab, release);
		return () => {
			if (connected.current && !remembered.current) revokeAccess();
			slot.release(tab);
		};
	}, [tab, release, revokeAccess, remembered]);
	useLayoutEffect(() => {
		if (!binding) return;
		const { tab } = binding;
		if (revoked || (!active && (connected.current || hold.kind === "failed" || hold.kind === "unavailable"))) {
			slot.release(tab);
			release();
			setNote("Access unavailable. Use one player tab on a personal Pi.");
			return;
		}
		if (!active || !guard || paired) return;
		connected.current = true;
		let live = true;
		void overlap((ctx) => {
			if (binding.intent === "once") return active.enable({}, ctx);
			const { id, browser, library } = binding.receipt;
			return binding.intent === "restore"
				? active.restore({ id, browser, library }, ctx)
				: active.remember({ id, browser, library }, ctx);
		}).then((result) => {
			if (!live || epoch !== player.epoch() || !slot.owns(tab)) return;
			if (result.kind !== "done" || !result.value) {
				slot.release(tab);
				release();
				setNote("Access not granted. Check this Pi and revoke any previous saved access.");
				return;
			}
			if (binding.intent === "remember" && !local.set(binding.receipt)) {
				slot.release(tab);
				release();
				void forget(binding.receipt.id);
				setNote("Browser storage unavailable. Allow access without Remember.");
				return;
			}
			if (binding.intent !== "once" && local.read()?.id !== binding.receipt.id) {
				slot.release(tab);
				release();
				return;
			}
			remembered.current = binding.intent !== "once" ? { ...binding.receipt, guard } : undefined;
			player.confirmAccess(epoch, remembered);
			setPaired(true);
			setNote("");
		});
		return () => {
			live = false;
		};
	}, [active, binding, hold.kind, local, overlap, paired, release, revoked, forget, epoch, player, remembered, guard]);
	useLayoutEffect(() => {
		if (!binding || !paired || binding.intent === "once") return;
		if (saved?.id !== binding.receipt.id) {
			slot.release(binding.tab);
			release();
		}
	}, [binding, paired, saved, release]);
	useLayoutEffect(() => {
		if (!paired || !active || !binding || !pending || pending === last.current || revoked) return;
		last.current = pending;
		let live = true;
		const start = performance.now();
		void overlap((ctx) => active.take({ id: pending }, ctx)).then((result) => {
			if (!live || epoch !== player.epoch() || !slot.owns(binding.tab)) return;
			if (binding.intent !== "once" && local.read()?.id !== binding.receipt.id) return;
			if (result.kind !== "done" || !result.value || performance.now() - start > 4000) {
				setNote("Command expired.");
				return;
			}
			const command = result.value;
			if (!checkValue(Control, command)) {
				setNote(control(command) === '{"accepted":true}' ? "" : "Command not available.");
				return;
			}
			const value = parseReply(command as Request, control(command));
			void overlap((ctx) => active.reply({ id: pending, value }, ctx));
		});
		return () => {
			live = false;
		};
	}, [active, binding, paired, pending, overlap, control, local, revoked, epoch, player]);
	function revoke() {
		if (!binding) return;
		slot.release(binding.tab);
		release();
		setNote("");
		if (binding.intent !== "once") void forget(binding.receipt.id);
	}
	function allow() {
		attempted.current = true;
		setNote("");
		const tab = crypto.randomUUID();
		if (remember) {
			const receipt = issue(props);
			if (!receipt || !ready || saved) return;
			setBinding({ tab, intent: "remember", receipt });
		} else setBinding({ tab, intent: "once" });
	}
	const body = (
		<>
			{binding ? (
				<>
					<button type="button" onClick={revoke}>
						{paired ? "Revoke music access" : "Cancel pairing"}
					</button>
					<small>
						{paired
							? binding.intent === "once"
								? "Playback and details shared for this visit."
								: "Playback and details shared · remembered here."
							: "Connecting…"}
					</small>
				</>
			) : (
				<>
					<small>
						Allow this chat’s agent to control playback and queues and search this library. File names, folders
						and tags may stay in chat and reach the model.
					</small>
					{library && ready && !saved && (
						<label>
							<input type="checkbox" checked={remember} onChange={(e) => setRemember(e.currentTarget.checked)} />{" "}
							Remember for this chat and Dropbox connection on this browser
						</label>
					)}
					<button type="button" onClick={allow}>
						Allow music access
					</button>
					{saved && (
						<button
							type="button"
							onClick={() => {
								setRemember(false);
								void forget(saved.id);
							}}
						>
							Revoke remembered music access
						</button>
					)}
				</>
			)}
			{(note || error) && <output>{error || note}</output>}
		</>
	);
	useLayoutEffect(() => props.panel.show(person, body));
	return null;
}
