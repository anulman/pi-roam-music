import type { SessionId } from "@earendil-works/pi-roam/v1";
import { PageConnection, useAction, useHeld, useRegistry, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Jukebox, type JukeView } from "./commands/jukebox.ts";
import { RemoteControls } from "./commands/jukebox-action.tsx";
import { type Action, command, type Listening, occurrence, type ReturnCue } from "./jukebox-client.ts";
import { Control, clock, Sleeve, Timeline } from "./now-playing.tsx";
import { AudioSource } from "./output-registry.ts";
import styles from "./player.module.css";
import type { Player } from "./player.ts";
import { QueueHandle } from "./queue-handle.tsx";
import { offered } from "./relay.ts";
import { Publisher, Sharing } from "./sharing.tsx";

export function useRoom(session: SessionId, tab: string) {
	const connected = useRegistry(PageConnection) === "connected";
	const source = useHeld(AudioSource, connected ? {} : undefined, ["allowed"]);
	const allowed = source.kind === "ready" && source.held.data.allowed;
	const room = useHeld(Jukebox, connected && allowed ? { session, tab } : undefined, ["view"]);
	const box = room.kind === "ready" ? room.held.plain : undefined;
	const view = room.kind === "ready" ? room.held.data.view : undefined;
	const { overlap } = useAction(box);
	const [sync, setSync] = useState<{ tab: string; lease: string; delta?: number }>();
	const lease = view?.lease;
	useEffect(() => {
		if (!box || !lease) return;
		let retired = false;
		const start = performance.now();
		const timeout = setTimeout(() => {
			retired = true;
			setSync({ tab, lease });
		}, 5000);
		void overlap((ctx) => box.time({}, ctx)).then((result) => {
			if (retired) return;
			clearTimeout(timeout);
			setSync({
				tab,
				lease,
				delta: result.kind === "done" ? result.value - (start + performance.now()) / 2 : undefined,
			});
		});
		return () => {
			clearTimeout(timeout);
			retired = true;
		};
	}, [box, lease, overlap, tab]);
	const current = sync?.tab === tab && lease === sync.lease ? sync : undefined;
	return {
		box,
		view,
		delta: current?.delta,
		failed:
			source.kind === "failed" ||
			source.kind === "unavailable" ||
			(source.kind === "ready" && !allowed) ||
			(!!current && current.delta === undefined) ||
			room.kind === "failed" ||
			room.kind === "unavailable",
		overlap,
	};
}

export function Playback({ player }: { player: Player }) {
	useSyncExternalStore(player.subscribe, player.snapshot);
	return (
		<>
			{Array.from(player.publications.values(), (publication) => (
				<Publisher key={publication.session} publication={publication} player={player} />
			))}
			{player.available &&
				[player.listener, player.candidate].map(
					(listener) => listener && <Follow key={listener.output.tab} player={player} listener={listener} />,
				)}
		</>
	);
}
function Follow({ player, listener }: { player: Player; listener: Listening }) {
	const tab = listener.output.tab;
	const { box, view, failed, delta, overlap } = useRoom(listener.session, tab);
	const version = useSyncExternalStore(player.subscribe, player.snapshot);
	useLayoutEffect(() => {
		if (failed) return player.leave(listener, "Jukebox unavailable.");
		if (!view || !box || delta === undefined || version !== player.snapshot()) return;
		const action = player.follow(listener, view, performance.now() + delta, async (request) => {
			const result = await overlap((ctx) => box.transfer(request, ctx));
			return result.kind === "done" ? result.value : "";
		});
		if (!action) return;
		void overlap((ctx) => box.act(action, ctx)).then((result) => {
			if (
				listener.output.tab === tab &&
				(result.kind !== "done" || (!result.value && listener.output.rejected(action)))
			)
				player.leave(listener, "Session changed. Play here to join again.");
		});
	}, [box, view, failed, delta, listener, player, overlap, tab, version]);
	return null;
}
function Resume({ player, cue, person }: { player: Player; cue: ReturnCue; person: string }) {
	const session = useWorkspace(cue.session, ["info"]);
	const { view, failed, delta } = useRoom(cue.session, player.pairs(cue.session).tab);
	if (!view || failed || delta === undefined || session.kind !== "ready" || !player.canReturn(cue, view)) return null;
	return (
		<button
			type="button"
			onClick={(event) => {
				if (!event.nativeEvent.isTrusted || !player.pairedWith(person) || !player.canReturn(cue, view)) return;
				if (player.join(cue.session, view)) void player.devices()?.prepare(event.nativeEvent);
			}}
		>
			Resume {session.held.data.info.name || "previous session"}
		</button>
	);
}
function Clock({
	view,
	delta,
	player,
	pending,
	send,
}: {
	view: JukeView;
	delta: number;
	player: Player;
	pending: boolean;
	send: (action: Action) => Promise<void>;
}) {
	const [, tick] = useState(0);
	useEffect(() => {
		if (!view.playing) return;
		const timer = setInterval(() => tick((t) => t + 1), 500);
		return () => clearInterval(timer);
	}, [view.playing]);
	const pos = player.positionOf(view, performance.now() + delta);
	const duration = view.queue[view.index].duration;
	const [preview, setPreview] = useState<number>();
	return (
		<Timeline shared position={(preview ?? pos) / 1000} duration={duration / 1000}>
			{view.manage && duration > 0 && (
				<input
					type="range"
					aria-label="Seek for everyone"
					aria-valuetext={`${clock((preview ?? pos) / 1000)} of ${clock(duration / 1000)}`}
					disabled={pending}
					min={0}
					max={duration - 1}
					value={Math.min(duration - 1, preview ?? pos)}
					onChange={(e) => {
						const value = e.currentTarget.valueAsNumber;
						if (preview === undefined) void send({ op: "seek", pos: value });
						else setPreview(value);
					}}
					onPointerDown={(e) => {
						setPreview(e.currentTarget.valueAsNumber);
						e.currentTarget.setPointerCapture?.(e.pointerId);
					}}
					onPointerCancel={() => setPreview(undefined)}
					onBlur={() => setPreview(undefined)}
					onPointerUp={() => {
						if (preview !== undefined) void send({ op: "seek", pos: preview });
						setPreview(undefined);
					}}
				/>
			)}
		</Timeline>
	);
}
type Panel = { compact: boolean; player: Player; session: SessionId; person: string; children: ReactNode };
export function JukeboxPanel(props: Panel) {
	if (props.player.library?.named) return <>{props.children}</>;
	const active = props.player.listener?.session;
	if (!active || active === props.session) return <QueuePanel {...props} />;
	return <OtherSession key={active} {...props} active={active} />;
}
function OtherSession({ active, ...props }: Panel & { active: SessionId }) {
	const { player, session } = props;
	const a = useWorkspace(active, ["info"]);
	const b = useWorkspace(session, ["info"]);
	const source = a.kind === "ready" ? a.held.data.info.name.trim() : "";
	const destination = b.kind === "ready" ? b.held.data.info.name.trim() : "";
	const collision = source.toLowerCase() === destination.toLowerCase();
	const listening = (source || "listening session") + (collision ? ` (${active.slice(-6)})` : "");
	const current = (destination || "this session") + (collision ? ` (${session.slice(-6)})` : "");
	const pairs = player.pairs(session);
	const viewing = pairs.viewedFrom === player.listener?.output.tab;
	const target = viewing ? session : active;
	return (
		<>
			<header className={styles.target}>
				<strong data-music-target="">{viewing ? `Viewing ${current}` : `Listening to ${listening}`}</strong>
				<button
					type="button"
					onClick={() => {
						pairs.viewedFrom = viewing ? undefined : player.listener?.output.tab;
						player.queueViewChanged();
					}}
				>
					{viewing ? `View listening session · ${listening}` : `View this session · ${current}`}
				</button>
			</header>
			<QueuePanel
				key={target}
				{...props}
				session={target}
				remote={viewing ? undefined : session}
				listening={listening}
				viewing={viewing ? current : undefined}
			/>
		</>
	);
}
function QueuePanel({
	compact,
	player,
	session,
	person,
	children,
	remote,
	listening,
	viewing,
}: Panel & { remote?: SessionId; listening?: string; viewing?: string }) {
	const pairs = player.pairs(session);
	const showPersonal = (visible: boolean) => {
		pairs.privateView = visible;
		player.queueViewChanged();
	};
	const { box, view, failed, delta } = useRoom(session, pairs.tab);
	const { run, pending } = useAction(box);
	const [notice, setNotice] = useState("");
	const [picker, setPicker] = useState<string>();
	const [search, setSearch] = useState("");
	const listener = player.listener;
	const here = listener?.session === session;
	const candidate = player.candidate;
	const switchHint = useId();
	const localPicker = useRef<HTMLSelectElement>(null);
	useLayoutEffect(() => {
		if (picker) localPicker.current?.focus();
	}, [picker]);
	const pause = here ? (
		<Control icon="pause" onClick={() => player.leave(listener)}>
			{listening ? `Pause ${listening} here` : "Pause here"}
		</Control>
	) : null;
	if (!view || !box || delta === undefined)
		return (
			<section>
				{children}
				{failed && (
					<button
						type="button"
						onClick={() => {
							pairs.tab = crypto.randomUUID();
							player.queueViewChanged();
						}}
					>
						Retry session connection
					</button>
				)}
				{failed ? "Jukebox unavailable." : here ? "Buffering…" : "Connecting jukebox…"}
				{pause}
			</section>
		);
	const { queue, index } = view;
	const error = notice || player.errorFor(session, view);
	const manage = !remote && view.manage;
	const row = queue[index];
	const localPlayback =
		!listener && (player.phase === "playing" || player.phase === "loading" || player.phase === "buffering");
	const privateView = !listener && (!row || pairs.privateView || localPlayback);
	const library = player.belongsTo(person) ? player.library : undefined;
	const local = library?.tracks ?? [];
	const paired = pairs.resolve(row, library);
	const shared = !paired && offered(view);
	const issue = shared ? player.relayIssue(view) : "";
	const entries = player.queue.entries;
	const picking = queue.find((item) => occurrence(item) === picker) ?? row;
	const choices: number[] = [];
	const query = search.trim().toLowerCase();
	for (let i = 0; i < local.length && choices.length < 100; i++)
		if (!query || local[i].title.toLowerCase().includes(query)) choices.push(i);
	const currentPair = pairs.resolve(picking, library);
	const selected = currentPair ? local.indexOf(currentPair) : -1;
	if (selected >= 0 && !choices.includes(selected)) choices.unshift(selected);
	const send = async (action: Action) => {
		const result = await run((ctx) => box.act(command(view, action), ctx));
		setNotice(result.kind === "done" && result.value ? "" : "Session changed. Check the queue.");
	};
	const controls = remote ? (
		<RemoteControls from={remote} to={session} idle={!view.joined} />
	) : (
		manage && (
			<button className={styles.stopAll} type="button" disabled={pending} onClick={() => void send({ op: "stop" })}>
				{viewing ? `Stop for everyone in ${viewing}` : "Stop for everyone"}
			</button>
		)
	);
	const share = (op: "replace" | "append") => {
		if (player.queue.entries !== entries || !player.belongsTo(person)) return;
		pairs.retain(queue);
		showPersonal(false);
		void send({ op, tracks: pairs.publish(entries, view.revision) });
	};
	return (
		<section data-jukebox="" className={styles.deck}>
			{(row || entries.length > 0) && (
				<div className={styles.scope}>
					<span>{privateView ? "Private queue" : "Session queue"}</span>
					{row && !listener && library && (
						<button
							type="button"
							className={styles.switcher}
							disabled={localPlayback}
							onClick={() => showPersonal(!privateView)}
						>
							{privateView ? (localPlayback ? "Pause to view session queue" : "Session queue") : "Private queue"}
						</button>
					)}
				</div>
			)}
			{privateView && children}
			{error && <small role="alert">{error}</small>}
			{player.resumeCue && <Resume player={player} cue={player.resumeCue} person={person} />}
			{candidate && (
				<button type="button" onClick={() => player.leave(candidate)}>
					Cancel switch
				</button>
			)}
			{row && !privateView && (
				<>
					<Sleeve
						shared
						title={row.title}
						detail={`Track ${index + 1} of ${queue.length}${view.joined ? ` · ${view.joined} listening` : ""}`}
						status={
							here
								? player.sharedState?.phase !== "playing"
									? "Buffering"
									: "Listening"
								: view.playing
									? "Playing in session"
									: view.joined
										? "Buffering"
										: "No listeners"
						}
					/>
					<Clock
						key={`${view.epoch}:${view.revision}`}
						view={remote ? { ...view, manage: false } : view}
						delta={delta}
						player={player}
						pending={pending}
						send={send}
					/>
					<div className={styles.transport}>
						{manage && (
							<Control
								icon="previous"
								disabled={pending || index === 0}
								onClick={() => void send({ op: "previous" })}
							>
								Previous
							</Control>
						)}
						{pause ?? (
							<Control
								icon="play"
								aria-describedby={viewing ? switchHint : undefined}
								disabled={
									pending ||
									!!candidate ||
									(paired ? !player.playable(paired) : !shared || !!issue) ||
									!player.available ||
									!player.hasOutput
								}
								onClick={(e) => {
									if (!e.nativeEvent.isTrusted || !player.pairedWith(person)) return;
									setNotice("");
									if (player.join(session, view, listener)) {
										void player.devices()?.prepare(e.nativeEvent);
										return;
									}
									if (row.duration > 0 && view.pos >= row.duration)
										setNotice("This track ended. Reset or choose another track.");
									else if (!player.errorFor(session, view))
										setNotice("Check the track and output, then tap Play again.");
								}}
							>
								{viewing ? `Play ${viewing} here` : "Play here"}
							</Control>
						)}
						{manage && (
							<Control
								icon="next"
								disabled={pending || !queue[index + 1]}
								onClick={() => void send({ op: "next" })}
							>
								Next
							</Control>
						)}
						{manage && !view.joined && (
							<Control icon="reset" disabled={pending} onClick={() => void send({ op: "reset" })}>
								Reset
							</Control>
						)}
					</div>
					{viewing && (
						<small className={styles.hint} id={switchHint}>
							Playing here pauses {listening} on this device. If playback fails after switching, tap Resume to go
							back.
						</small>
					)}
					{view.joined > 0 && controls}
					{!here && issue && <small>{issue}</small>}
					<Sharing
						key={`${session}:${row.key}:${row.insertedAt}:${paired?.id}:${view.guard}:${view.shareNonce}:${view.revision}`}
						player={player}
						session={session}
						person={person}
						view={view}
						box={box}
						track={paired}
						remote={!!remote}
					/>

					{!here &&
						!paired &&
						!shared &&
						(local.length ? (
							<button
								type="button"
								className={styles.pair}
								onClick={() => {
									if (picking === row) localPicker.current?.focus();
									else {
										setPicker(occurrence(row));
										setSearch("");
									}
								}}
							>
								Pair to play
							</button>
						) : (
							<small>Connect your library in Music settings to listen here.</small>
						))}
					<section className={styles.queue}>
						<h3>Queue ({queue.length})</h3>
						{queue.map((track, i) => {
							const mapped = pairs.resolve(track, library);
							return (
								<div
									data-queue-row=""
									className={styles.row}
									data-current={index === i || undefined}
									key={occurrence(track)}
								>
									<div className={styles.entry}>
										{manage ? (
											<button
												type="button"
												title={track.title}
												aria-current={index === i ? true : undefined}
												disabled={pending}
												onClick={() => void send({ op: "select", index: i })}
											>
												{i + 1}. {track.title}
											</button>
										) : (
											<strong title={track.title}>
												{i + 1}. {track.title}
											</strong>
										)}
										{manage && (
											<QueueHandle
												title={track.title}
												index={i}
												count={queue.length}
												revision={view.revision}
												disabled={pending}
												move={(to) => void send({ op: "move", index: i, to })}
											/>
										)}
										{manage && (
											<Control
												icon="remove"
												disabled={pending}
												onClick={() => void send({ op: "remove", index: i })}
											>{`Remove ${i + 1}`}</Control>
										)}
									</div>
									{local.length > 0 &&
										(track === picking ? (
											<>
												{local.length > 100 && (
													<input
														type="search"
														aria-label="Find local recording"
														placeholder="Search local tracks"
														value={search}
														onChange={(e) => setSearch(e.currentTarget.value)}
													/>
												)}
												<select
													ref={localPicker}
													aria-label={`Local track ${i + 1}`}
													disabled={here && i === index}
													value={selected < 0 ? "" : selected}
													onChange={(e) => {
														const value = e.currentTarget.value;
														pairs.pair(track, value === "" ? undefined : local[Number(value)]);
														player.queueViewChanged();
													}}
												>
													<option value="">Choose local recording</option>
													{choices.map((j) => (
														<option key={local[j].id} value={j}>
															{j + 1}. {local[j].title}
														</option>
													))}
												</select>
											</>
										) : (
											<button
												type="button"
												onClick={() => {
													setPicker(occurrence(track));
													setSearch("");
												}}
											>
												{mapped ? `Paired: ${mapped.title}` : "Pair this recording"}
											</button>
										))}
								</div>
							);
						})}
						{manage && (
							<button type="button" disabled={pending} onClick={() => void send({ op: "clear" })}>
								Clear session queue
							</button>
						)}
					</section>
					{controls && !view.joined && (
						<details>
							<summary>Session options</summary>
							<small>Stop also prevents disconnected listeners from rejoining automatically.</small>
							{controls}
						</details>
					)}
				</>
			)}
			{!row && (
				<>
					{!library ? (
						<Sleeve title="No tracks yet" detail="Connect your library to start a queue." status="Session" />
					) : (
						!compact && <small>No tracks in this session yet.</small>
					)}
					{pause}
				</>
			)}
			{!compact && manage && library && entries.length > 100 && (
				<small>Session queues take up to 100 tracks. Shorten your private queue to import it.</small>
			)}
			{!compact && manage && library && entries.length > 0 && entries.length <= 100 && (
				<details data-import="">
					<summary>Import private queue</summary>
					<small>These titles stay visible to current and future session members until removed or cleared.</small>
					<p className={styles.imports}>{entries.map((t) => t.title).join(" · ")}</p>
					<div className={styles.actions}>
						<button type="button" disabled={pending} onClick={() => share("replace")}>
							Replace session queue
						</button>
						<button
							type="button"
							disabled={pending || queue.length + entries.length > 100}
							onClick={() => share("append")}
						>
							Add to session queue
						</button>
					</div>
				</details>
			)}
		</section>
	);
}
