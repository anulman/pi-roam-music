import type { SessionId } from "@earendil-works/pi-roam/v1";
import { Popover, usePopup } from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute, meRoute, TitleBarItem } from "@earendil-works/pi-roam/v1/web/chrome";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { type ReactNode, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { filterTracks } from "./discovery.ts";
import { JukeboxPanel } from "./jukebox.tsx";
import { Browse, Libraries } from "./library-panel.tsx";
import { local } from "./local.ts";
import { Control, NowPlaying, Sleeve } from "./now-playing.tsx";
import { OutputPicker } from "./output-picker.tsx";
import styles from "./player.module.css";
import { audioRequired, type Player } from "./player.ts";
import type { Provider, SourceProps } from "./provider.ts";
import { RememberContext } from "./providers/cloud/remember.tsx";
import { batchLimit } from "./queue.ts";
import { QueueHandle } from "./queue-handle.tsx";
import titleStyles from "./status.module.css";
import { readTags } from "./tags.ts";

function Files({ connect }: SourceProps) {
	const input = useRef<HTMLInputElement>(null);
	const [notice, setNotice] = useState("");
	const pending = useRef<AbortController | null>(null);
	useEffect(() => () => pending.current?.abort(), []);
	function choose(folder: boolean) {
		const node = input.current;
		if (!node) return;
		node.toggleAttribute("webkitdirectory", folder);
		node.click();
	}
	return (
		<section>
			<small>Access ends on disconnect or reload.</small>
			<input
				hidden
				type="file"
				accept="audio/*,.m4a,.flac,.opus"
				multiple
				ref={input}
				onChange={async (event) => {
					pending.current?.abort();
					const library = local(Array.from(event.currentTarget.files ?? []));
					event.currentTarget.value = "";
					if (!library.tracks.length) setNotice("Choose supported audio files.");
					else {
						const controller = new AbortController();
						pending.current = controller;
						setNotice("Reading file details…");
						try {
							library.tracks = await readTags(library.tracks, controller.signal);
						} catch {
							if (!controller.signal.aborted) setNotice("Could not read file details.");
							return;
						}
						if (!controller.signal.aborted) connect(library);
					}
				}}
			/>
			<div className={styles.actions}>
				<button type="button" className={styles.primary} onClick={() => choose(false)}>
					Choose files
				</button>
				{"webkitdirectory" in HTMLInputElement.prototype && (
					<button type="button" onClick={() => choose(true)}>
						Choose folder
					</button>
				)}
			</div>
			{notice && <div role="alert">{notice}</div>}
		</section>
	);
}

function Sources({ providers, connect, supports }: { providers: Provider[] } & SourceProps) {
	const [id, setId] = useState("");
	const Selected = id === "local" ? Files : providers.find((provider) => provider.id === id)?.Setup;
	return (
		<>
			<label>
				Music source
				<select aria-label="Music source" value={id} onChange={(event) => setId(event.currentTarget.value)}>
					<option value="">Choose a source…</option>
					<option value="local">Files on this device</option>
					{providers.map((p) => (
						<option key={p.id} value={p.id}>
							{p.name}
						</option>
					))}
				</select>
			</label>
			{Selected && <Selected key={id} connect={connect} supports={supports} />}
		</>
	);
}

function prepareNamed(player: Player, event: Event) {
	if (player.library?.named && event.isTrusted) void player.devices()?.prepare(event);
}
function Controls({ player }: { player: Player }) {
	const tracks = player.library?.tracks;
	if (!tracks?.length || !player.hasOutput) return null;
	const { entries, revision } = player.queue;
	if (!entries.length) {
		if (!tracks.some(player.playable)) return <small>No playable tracks for this source and browser.</small>;
		const start = () => {
			if (player.library?.tracks !== tracks || player.queue.entries.length) return;
			const ids: string[] = [];
			for (const track of filterTracks(tracks, {})) {
				if (player.playable(track)) ids.push(track.id);
				if (ids.length === batchLimit) break;
			}
			const result = player.execute({ cmd: "replace", ids, revision });
			if (!("error" in result)) player.play();
		};
		return (
			<button
				type="button"
				className={styles.primary}
				disabled={!player.available}
				onClick={(event) => {
					prepareNamed(player, event.nativeEvent);
					start();
				}}
			>
				{tracks.length > batchLimit ? `Play up to ${batchLimit} supported tracks` : "Play library from start"}
			</button>
		);
	}
	const current = player.queue.current;
	const active = player.phase === "playing" || player.phase === "loading" || player.phase === "buffering";
	return (
		<div className={styles.transport}>
			<Control
				icon="previous"
				disabled={current <= 0}
				onClick={(event) => {
					prepareNamed(player, event.nativeEvent);
					player.execute({ cmd: "previous" });
				}}
			>
				Previous
			</Control>
			{active ? (
				<Control icon={player.phase === "loading" ? "stop" : "pause"} onClick={() => player.pause()}>
					{player.phase === "loading" ? "Cancel" : "Pause"}
				</Control>
			) : (
				<Control
					icon="play"
					onClick={(event) => {
						prepareNamed(player, event.nativeEvent);
						player.play();
					}}
				>
					{player.phase === "talking" ? "Resume" : player.phase === "error" ? "Retry" : "Play"}
				</Control>
			)}
			<Control
				icon="next"
				disabled={current < 0 || !entries[current + 1]}
				onClick={(event) => {
					prepareNamed(player, event.nativeEvent);
					player.execute({ cmd: "next" });
				}}
			>
				Next
			</Control>
			{player.phase === "playing" && (
				<button className={styles.talk} title="Pause to talk" type="button" onClick={() => player.pause(true)}>
					Talk
				</button>
			)}
		</div>
	);
}

type PanelProps = { player: Player; person: string; session?: SessionId; children?: ReactNode };
function PrivateQueue({ player, compact }: { player: Player; compact: boolean }) {
	const { entries, revision } = player.queue;
	const count = entries.length;
	const list = useRef<HTMLDivElement>(null);
	function reorder(position: number, to: number, keyboard: boolean) {
		const result = player.execute({ cmd: "move", position, to, revision });
		if (keyboard && !("error" in result))
			requestAnimationFrame(() => {
				if (player.queue.revision === revision + 1)
					list.current?.children[to]?.querySelector<HTMLButtonElement>('[data-action="grip"]')?.focus();
			});
	}

	return (
		<>
			<NowPlaying player={player} />
			{!count && player.library && (
				<Sleeve
					title={player.library.name}
					detail={`${player.library.tracks.length} tracks`}
					status="Your library"
				/>
			)}
			{player.error && <span className={styles.reason}>{player.error}</span>}
			{!player.track && player.loading && <output>{player.loading}</output>}
			<Controls player={player} />
			{count > 0 && (
				<details>
					<summary>Queue ({count})</summary>
					<div className={styles.cues} ref={list}>
						{entries.map((track, i) => {
							const title = track.title || track.filename || "Untitled track";
							return (
								<div className={styles.entry} data-queue-row="" key={`${i}:${track.id}`}>
									<button
										type="button"
										disabled={!player.hasOutput}
										aria-current={player.queue.current === i ? "true" : undefined}
										onClick={(event) => {
											prepareNamed(player, event.nativeEvent);
											void player.select(i);
										}}
									>
										{i + 1}. {title}
										{!player.playable(track) && " · Unsupported"}
									</button>
									<QueueHandle
										title={title}
										index={i}
										count={count}
										revision={revision}
										disabled={!player.available}
										move={(to, keyboard) => reorder(i, to, keyboard)}
									/>
								</div>
							);
						})}
					</div>
					<button type="button" onClick={() => player.execute({ cmd: "clear", revision })}>
						Clear queue
					</button>
				</details>
			)}
			{(!compact || player.queueWarning) && player.queueMessage && (
				<small data-queue-status>{player.queueMessage}</small>
			)}
		</>
	);
}
export function MusicPanel({ player, person, session, children, close }: PanelProps & { close?: () => void }) {
	useSyncExternalStore(player.subscribe, player.snapshot);
	if (player.library && !player.belongsTo(person)) return null;
	const devices = player.devices();
	const compact = !!close;
	const personal = !player.listener && <PrivateQueue player={player} compact={compact} />;
	return (
		<section data-music-panel="" className={styles.player}>
			{session ? (
				<JukeboxPanel
					compact={compact}
					key={`${person}:${session}`}
					player={player}
					person={person}
					session={session}
				>
					{personal}
				</JukeboxPanel>
			) : (
				personal
			)}
			{(!compact || !player.library) && (
				<button
					className={player.library ? undefined : styles.primary}
					type="button"
					onClick={() => {
						close?.();
						openModalRoute(MeModalRoute, meRoute.format({ kind: "section", name: "music" }));
					}}
				>
					{player.library ? "Music settings" : "Connect library"}
				</button>
			)}
			{devices && <OutputPicker devices={devices} />}
			{!compact && player.library?.named && !player.listener && (
				<Browse key={player.generation} player={player} library={player.library} />
			)}
			{!player.library?.named && <div className={styles.access}>{children}</div>}
		</section>
	);
}
export function localPlayback(player: Player) {
	const phase = player.listener ? (player.sharedState?.phase ?? "loading") : player.phase;
	const indicator = phase === "buffering" || phase === "playing" ? phase : "idle";
	const state = {
		buffering: "Buffering",
		playing: "Playing",
		idle: phase === "loading" ? "Loading" : player.track ? "Paused" : "Idle",
	}[indicator];
	return { indicator, state };
}

export function Mini({
	icon,
	visible,
	titleBar,
	status,
	...props
}: PanelProps & { icon: ReactNode; visible: boolean; titleBar?: boolean; status?: string }) {
	const { player } = props;
	useSyncExternalStore(player.subscribe, player.snapshot);
	const popup = usePopup();
	const trigger = useRef<HTMLButtonElement>(null);
	const [expanded, expand] = useState(false);
	const onOpenChange: typeof popup.onOpenChange = (next, details) => {
		if (next && !popup.open) expand(!status);
		popup.onOpenChange(next, details);
	};
	if (!visible && !popup.open) return null;
	const { indicator, state } = localPlayback(player);
	const preview = titleBar && (popup.open ? !expanded : !!status);
	const note = (
		<Popover.Root popup={{ ...popup, onOpenChange }}>
			<Popover.Trigger
				ref={trigger}
				aria-label={status ?? `Music · ${state}`}
				className={styles.note}
				openOnHover={preview}
				delay={0}
				onFocus={(event) => {
					if (!popup.open && preview && event.currentTarget.matches(":focus-visible")) onOpenChange(true);
				}}
				onClick={(event) => {
					if (!preview && event.nativeEvent.isTrusted && !popup.open)
						void player.devices()?.prepare(event.nativeEvent);
				}}
				data-music-toggle={titleBar ? undefined : indicator}
				data-passive-status={preview ? "" : undefined}
				data-music-indicator={titleBar ? indicator : undefined}
			>
				{icon}
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner side={titleBar ? "bottom" : "top"} align="end" sideOffset={8}>
					<Popover.Popup
						onKeyDown={(event) => {
							if (preview && event.key === "Escape") trigger.current?.focus();
						}}
						className={preview ? titleStyles.status : styles.mini}
						initialFocus={preview ? false : undefined}
						data-music-popup={preview ? undefined : ""}
						data-passive-status={preview ? "" : undefined}
						data-music-indicator-popup={preview ? "" : undefined}
					>
						{preview ? (
							<>
								<Popover.Title>{status ?? `Music · ${state}`}</Popover.Title>
								<button
									type="button"
									onClick={(e) => {
										if (e.nativeEvent.isTrusted) void player.devices()?.prepare(e.nativeEvent);
										expand(true);
									}}
								>
									Open player
								</button>
							</>
						) : (
							<>
								<Popover.Title className={styles.hidden}>Music</Popover.Title>
								<MusicPanel {...props} close={() => popup.onOpenChange(false)} />
							</>
						)}
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
	return titleBar ? <TitleBarItem>{note}</TitleBarItem> : note;
}

export function Music({
	player,
	person,
	providers,
	children,
}: {
	player: Player;
	person: string;
	providers: Provider[];
	children?: ReactNode;
}) {
	useSyncExternalStore(player.subscribe, player.snapshot);

	const state = useContext(RememberContext);
	const memory = state?.memory.person === person ? state.memory : undefined;
	const library = player.library;
	const generation = player.generation;
	if (library && !player.belongsTo(person)) return null;
	const count = library?.tracks.length;
	return (
		<div className={styles.panel}>
			<div className={styles.panel} data-music={!library ? "setup" : count ? "player" : "empty"}>
				{!library?.named && <h3>Personal source</h3>}
				{!player.pairedWith(person) && <small>{audioRequired}</small>}
				{library ? (
					<section>
						<strong>
							{library.name} · {count} {count === 1 ? "track" : "tracks"}
						</strong>
						<div className={styles.actions}>
							{library.refresh && (
								<button
									type="button"
									disabled={!player.available || player.refreshing}
									onClick={player.refresh}
								>
									{player.refreshing ? "Refreshing…" : "Refresh Dropbox"}
								</button>
							)}
							<button type="button" onClick={player.disconnect}>
								{library.named ? "Close in player" : "Disconnect"}
							</button>
						</div>
						{player.refreshMessage ? (
							<output>{player.refreshMessage}</output>
						) : (
							!count && <small>Add audio to the Dropbox app folder, then refresh.</small>
						)}
					</section>
				) : (
					!memory?.loading && (
						<Sources
							key={memory?.epoch}
							providers={providers}
							supports={player.formatsFor(person)}
							connect={(source) => {
								memory?.stop();
								if (source.remembered && memory) void memory.connect(source, generation);
								else player.connect(person, source, generation);
							}}
						/>
					)
				)}
				{memory?.value && state && (
					<section>
						<small>
							{memory.message ||
								(library?.remembered
									? "Disconnect lasts until reload. Forget to stop restoring Dropbox."
									: "Dropbox saved for this browser.")}
						</small>
						<div className={styles.actions}>
							{!library && (!memory.needsCode || memory.loading) && (
								<button
									type="button"
									disabled={memory.writing}
									onClick={() => {
										if (memory.loading) {
											memory.stop();
											memory.update("Restore canceled.");
										} else void memory.restore();
									}}
								>
									{memory.loading ? "Cancel restore" : "Reconnect Dropbox"}
								</button>
							)}
							<button type="button" disabled={memory.writing} onClick={state.forget}>
								Forget Dropbox
							</button>
						</div>
					</section>
				)}
				{!library?.named && children}
			</div>
			{library?.named && !player.listener && (
				<>
					<Controls player={player} />
					{player.error && <div role="alert">{player.error}</div>}
					<Browse key={generation} player={player} library={library} />
				</>
			)}
			<Libraries
				key={person}
				player={player}
				person={person}
				stopRestore={() => {
					if (memory?.loading) {
						memory.stop();
						memory.update("Restore canceled.");
					}
				}}
			/>
		</div>
	);
}
