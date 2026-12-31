import { checkValue, type FacetSelf, type SessionId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { PageConnection, useAction, useHeld, useHost, useMe } from "@earendil-works/pi-roam/v1/web";
import { type ItemCall, toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import {
	type MouseEvent,
	type ReactNode,
	useCallback,
	useLayoutEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { authorizePlayCard } from "../play-card.ts";
import styles from "../player.module.css";
import type { Player } from "../player.ts";
import { browserReply } from "./access.ts";
import { issue, matches, type Receipt } from "./consent.ts";
import { ACCESS_TOOL, AccessOffer, Control, MusicReceiver, MusicReceiverV3, type Request } from "./contract.ts";
import { ForgetAccess, useSavedAccess } from "./saved.tsx";
import { pairingSlot } from "./slot.ts";

const slot = pairingSlot();
type View = Pick<Props, "session" | "conversation" | "person"> & {
	card?: string;
	status: ReactNode;
	issue: string;
	bound: boolean;
	grant: () => string | undefined;
	prompt: ReactNode;
};
export class AccessPanel {
	#views = new Set<View>();
	#listeners = new Set<() => void>();
	subscribe = (fn: () => void) => {
		this.#listeners.add(fn);
		return () => {
			this.#listeners.delete(fn);
		};
	};
	read = () => (this.#views.size === 1 ? this.#views.values().next().value : undefined);
	binding = () => Array.from(this.#views).find((view) => view.bound) ?? this.read();
	show(view: View) {
		this.#views.add(view);
		for (const fn of this.#listeners) fn();
		return () => {
			this.#views.delete(view);
			for (const fn of this.#listeners) fn();
		};
	}
}
export function AccessSettings({ person, panel }: Pick<Props, "person" | "panel">) {
	const current = useSyncExternalStore(panel.subscribe, panel.binding);
	return current?.person === person ? current.status : <ForgetAccess person={person} />;
}
export function AccessIssue({
	person,
	panel,
	session,
	conversation,
}: Pick<Props, "person" | "panel" | "session" | "conversation">) {
	const view = useSyncExternalStore(panel.subscribe, panel.read);
	return view?.person === person && view.session === session && view.conversation === conversation && view.issue ? (
		<output>{view.issue}</output>
	) : null;
}
export function AccessStatus({
	panel,
	person,
	session,
	conversation,
}: Pick<Props, "panel" | "person"> & Partial<Pick<Props, "session" | "conversation">>) {
	const view = useSyncExternalStore(panel.subscribe, panel.read);
	return view?.person === person && view.session === session && view.conversation === conversation ? (
		view.status
	) : (
		<ForgetAccess person={person} />
	);
}
export function installAccessCard(self: FacetSelf, panel: AccessPanel) {
	function Item({ call }: { call: ItemCall }) {
		const me = useMe();
		const view = useSyncExternalStore(panel.subscribe, panel.read);
		const details = call.details;
		if (
			me?.kind !== "person" ||
			!view?.card ||
			me.person !== view.person ||
			call.session !== view.session ||
			call.status !== "done" ||
			!details ||
			typeof details !== "object" ||
			Array.isArray(details) ||
			details.card !== view.card
		)
			return <small>Private library request unavailable. Check the library and open this chat on one tab.</small>;
		return (
			<section className={styles.panel} key={view.card} data-music-access="" aria-label="Library access">
				{view.prompt}
			</section>
		);
	}
	toolCard(self, ACCESS_TOOL, { standalone: true, item: Item });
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
type Claim = {
	person: string;
	session: SessionId;
	conversation: ConversationKey;
	generation: number;
	epoch: number;
	binding: Binding;
	active: object;
	guard: string;
	last: { current: string };
};
const parked = new WeakMap<Player, Claim>();
const remounting = new WeakSet<Player>();
export function remount(player: Player) {
	remounting.add(player);
	queueMicrotask(() => remounting.delete(player));
}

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
			queueMicrotask(drop);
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
	const [page] = useState(() => crypto.randomUUID());
	const request = useHeld(AccessOffer, { session, conversation, tab: page }, ["card"]);
	const offer = request.kind === "ready" ? request.held.plain : undefined;
	const card = request.kind === "ready" ? request.held.data.card : undefined;
	const { run, pending: busy } = useAction(offer);
	const host = useHost();
	const [answered, setAnswered] = useState("");
	const [paired, setPaired] = useState(false);
	const tab = binding?.tab;
	// Only the original contract carries Roam's no-linger flag. Releasing this hold ends the grant.
	const hold = useHeld(MusicReceiverV3, tab ? { session, conversation, tab } : undefined, [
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
	const transfer = useRef<Claim | undefined>(undefined);
	const last = useRef("");
	const connected = useRef(false);
	const release = useCallback(() => {
		if (connected.current || remembered.current) revokeAccess();
		remembered.current = undefined;
		connected.current = false;
		setPaired(false);
		setBinding(undefined);
	}, [revokeAccess, remembered]);
	const eligible = matches(saved, props);
	useLayoutEffect(() => {
		const prior = parked.get(player);
		if (
			!prior ||
			!remounting.has(player) ||
			prior.person !== person ||
			prior.session !== session ||
			prior.conversation !== conversation ||
			prior.epoch !== epoch ||
			player.generation !== prior.generation ||
			!slot.free()
		)
			return;
		const binding = prior.binding;
		if (
			binding.intent !== "once" &&
			(!eligible || local.read()?.id !== binding.receipt.id || local.read()?.browser !== binding.receipt.browser)
		)
			return;
		parked.delete(player);
		queueMicrotask(() => {
			if (transfer.current === prior) revokeAccess();
		});
		attempted.current = true;
		transfer.current = prior;
		last.current = prior.last.current;
		connected.current = true;
		setBinding(binding);
	}, [person, session, conversation, player, epoch, eligible, local, revokeAccess]);
	const settled = useRef<Claim | undefined>(undefined);
	useLayoutEffect(() => {
		settled.current =
			paired && active && guard && binding && !revoked
				? {
						person,
						session,
						conversation,
						generation: player.generation,
						epoch,
						binding,
						active,
						guard,
						last,
					}
				: undefined;
	});
	const devices = useSyncExternalStore(player.subscribe, player.devices);
	const grant = useCallback(() => {
		if (!binding || !paired || !active || revoked || !connected.current || !slot.owns(binding.tab)) return;
		if (binding.intent !== "once" && local.read()?.id !== binding.receipt.id) return;
		return binding.tab;
	}, [binding, paired, active, revoked, local]);
	useLayoutEffect(() => {
		if (!devices || !grant()) return;
		return authorizePlayCard(player, devices, { session, conversation }, () => !!grant());
	}, [devices, grant, player, session, conversation]);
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
			const claim = settled.current;
			if (
				connected.current &&
				claim &&
				claim.binding.tab === tab &&
				epoch === player.epoch() &&
				player.online &&
				host.usableRegistry(PageConnection)?.value === "connected" &&
				slot.owns(tab)
			) {
				remembered.current = undefined;
				parked.set(player, claim);
				queueMicrotask(() => {
					if (parked.get(player) !== claim) return;
					parked.delete(player);
					revokeAccess();
				});
			} else if (connected.current && !remembered.current) revokeAccess();
			slot.release(tab);
		};
	}, [tab, release, revokeAccess, remembered, epoch, player, host]);
	useLayoutEffect(() => {
		if (!binding) return;
		const { tab } = binding;
		if (revoked || (!active && (connected.current || hold.kind === "failed" || hold.kind === "unavailable"))) {
			slot.release(tab);
			release();
			setNote("This chat’s private library connection ended. Check your library and chat permissions.");
			return;
		}
		if (!active || !guard || paired) return;
		const prior = transfer.current;
		if (prior) {
			transfer.current = undefined;
			if (active !== prior.active || guard !== prior.guard || binding !== prior.binding) {
				slot.release(tab);
				release();
				return;
			}
			remembered.current = binding.intent !== "once" ? { ...binding.receipt, guard } : undefined;
			player.confirmAccess(epoch, remembered);
			setPaired(true);
			return;
		}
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
				setNote("This chat could not connect to the library. Check for another connected tab or saved grant.");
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
		const stop = new AbortController();
		const start = performance.now();
		void overlap(async (parent) => {
			const ctx = withAbortSignal(AbortSignal.any([stop.signal, AbortSignal.timeout(4000)]), parent);
			const ref = await host.get(MusicReceiver, { session, conversation, tab: binding.tab }, ctx, {
				readyTimeout: 4000,
			});
			try {
				return await ref.deliver({ id: pending }, ctx);
			} finally {
				ref.release();
			}
		}).then((result) => {
			if (stop.signal.aborted || epoch !== player.epoch() || !slot.owns(binding.tab)) return;
			if (binding.intent !== "once" && local.read()?.id !== binding.receipt.id) return;
			if (result.kind !== "done" || !result.value || performance.now() - start > 4000) {
				setNote("Command expired.");
				return;
			}
			const { command, requested, atomic } = result.value;
			if (!checkValue(Control, command)) {
				const reply =
					command.cmd === "play" && command.query?.trim() ? control(command, requested) : { error: "unavailable" };
				const accepted = "accepted" in reply;
				if (accepted) setNote("");
				else if (player.listener) setNote("This device is listening to a session. Use the session controls.");
				else if (!player.available) setNote("Private playback is unavailable. Check the player connection.");
				else if ("error" in reply && reply.error === "no_match") setNote("No matching track.");
				else if ("error" in reply && reply.error === "ambiguous") setNote("More than one track matched.");
				else setNote("Playback command declined. Check the current track and output.");
				void overlap((ctx) => active.reply({ id: pending, value: accepted }, ctx));
				return;
			}
			const value = browserReply(command as Request, control(command, requested, atomic));
			void overlap((ctx) => active.reply({ id: pending, value }, ctx));
		});
		return () => stop.abort();
	}, [active, binding, paired, pending, overlap, control, local, revoked, epoch, player, host, session, conversation]);
	function current() {
		const view = props.panel.read();
		return (
			!!card &&
			card === view?.card &&
			epoch === player.epoch() &&
			player.belongsTo(person) &&
			host.usableRegistry(PageConnection)?.value === "connected"
		);
	}
	function revoke(event: MouseEvent<HTMLButtonElement>) {
		if (!binding || !event.nativeEvent.isTrusted || document.visibilityState !== "visible" || !slot.owns(binding.tab))
			return;
		if (card) setAnswered(card);
		slot.release(binding.tab);
		release();
		setNote("");
		if (binding.intent !== "once") void forget(binding.receipt.id);
	}
	async function answer(allow: boolean, remember: boolean) {
		if (!offer || !card || binding || !current() || document.visibilityState !== "visible") return;
		setAnswered(card);
		const result = await run((ctx) => offer.claim({ id: card }, ctx));
		if (!allow || !current() || document.visibilityState !== "visible") return;
		if (result.kind !== "done" || !result.value) {
			setNote("Library request expired or unavailable.");
			return;
		}
		attempted.current = true;
		setNote("");
		const tab = crypto.randomUUID();
		if (remember) {
			const receipt = issue(props);
			if (!receipt || !ready || local.read()) return;
			setBinding({ tab, intent: "remember", receipt });
		} else setBinding({ tab, intent: "once" });
	}
	const status = (
		<>
			{binding ? (
				<>
					<button type="button" onClick={revoke}>
						{paired ? "Revoke library access" : "Cancel pairing"}
					</button>
					<small>
						{!paired
							? "Connecting…"
							: binding.intent === "once"
								? "One chat can control playback, edit your queue and search your library for this visit."
								: "Playback control, queue editing and library search remembered for one chat."}
					</small>
				</>
			) : (
				<ForgetAccess person={person} />
			)}
			{(note || error) && <output>{error || note}</output>}
		</>
	);
	const prompt = (
		<>
			{!binding &&
				(answered === card ? (
					<small>{busy ? "Checking…" : "Library access not granted."}</small>
				) : (
					<Prompt canRemember={!!library && ready && !saved} answer={answer} />
				))}
			{status}
			{paired && <small>Reply in chat to continue.</small>}
		</>
	);
	useLayoutEffect(() =>
		props.panel.show({
			person,
			session,
			conversation,
			card,
			status,
			prompt,
			grant,
			issue: error || note,
			bound: !!binding,
		}),
	);
	return null;
}
function Prompt({
	canRemember,
	answer,
}: {
	canRemember: boolean;
	answer: (allow: boolean, remember: boolean) => Promise<void>;
}) {
	const [remember, setRemember] = useState(false);
	function click(event: MouseEvent<HTMLButtonElement>, allow: boolean) {
		if (event.nativeEvent.isTrusted) void answer(allow, canRemember && remember);
	}
	return (
		<>
			<small>
				Allow this chat’s agent to control private playback, inspect and edit your queue, and search this library?
				File names, folders and tags may reach the model and stay in chat. Access lasts{" "}
				{remember ? "until revoked for this chat and Dropbox connection in this browser." : "for this visit only."}
			</small>
			{canRemember && (
				<label style={{ display: "flex", alignItems: "center" }}>
					<input
						type="checkbox"
						style={{ width: 20, minHeight: 20, flex: "none" }}
						checked={remember}
						onChange={(e) => {
							if (e.nativeEvent.isTrusted) setRemember(e.currentTarget.checked);
						}}
					/>{" "}
					Remember for this chat and Dropbox connection on this browser
				</label>
			)}
			<button className={styles.primary} type="button" onClick={(e) => click(e, true)}>
				Allow library access
			</button>
			<button type="button" onClick={(e) => click(e, false)}>
				Not now
			</button>
		</>
	);
}
