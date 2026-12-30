import type { SessionId } from "@earendil-works/pi-roam/v1";
import { Popover, usePopup } from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute, meRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { type ReactNode, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { filterTracks } from "./discovery.ts";
import { JukeboxPanel } from "./jukebox.tsx";
import { local } from "./local.ts";
import { Control, NowPlaying, Sleeve } from "./now-playing.tsx";
import { OutputPicker } from "./output-picker.tsx";
import styles from "./player.module.css";
import { audioRequired, type Player } from "./player.ts";
import type { Provider, SourceProps } from "./provider.ts";
import { RememberContext } from "./providers/cloud/remember.tsx";
import { batchLimit } from "./queue.ts";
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
			<button type="button" className={styles.primary} disabled={!player.available} onClick={start}>
				{tracks.length > batchLimit ? `Play up to ${batchLimit} supported tracks` : "Play library from start"}
			</button>
		);
	}
	const current = player.queue.current;
	const active = player.phase === "playing" || player.phase === "loading" || player.phase === "buffering";
	return (
		<div className={styles.transport}>
			<Control icon="previous" disabled={current <= 0} onClick={() => player.execute({ cmd: "previous" })}>
				Previous
			</Control>
			{active ? (
				<Control icon={player.phase === "loading" ? "stop" : "pause"} onClick={() => player.pause()}>
					{player.phase === "loading" ? "Cancel" : "Pause"}
				</Control>
			) : (
				<Control icon="play" onClick={player.play}>
					{player.phase === "talking" ? "Resume" : player.phase === "error" ? "Retry" : "Play"}
				</Control>
			)}
			<Control
				icon="next"
				disabled={current < 0 || !entries[current + 1]}
				onClick={() => player.execute({ cmd: "next" })}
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

type PanelProps = { player: Player; person: string; session?: SessionId; children: ReactNode };
function PrivateQueue({ player }: { player: Player }) {
	const { entries, revision } = player.queue;
	const count = entries.length;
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
					<div className={styles.cues}>
						{entries.map((track, i) => (
							<button
								type="button"
								key={`${i}:${track.id}`}
								disabled={!player.hasOutput}
								aria-current={player.queue.current === i ? "true" : undefined}
								onClick={() => void player.select(i)}
							>
								{i + 1}. {track.title || track.filename || "Untitled track"}
								{!player.playable(track) && " · Unsupported"}
							</button>
						))}
					</div>
					<button type="button" onClick={() => player.execute({ cmd: "clear", revision })}>
						Clear queue
					</button>
				</details>
			)}
			{player.queueMessage && <small data-queue-status>{player.queueMessage}</small>}
		</>
	);
}
export function MusicPanel({ player, person, session, children, close }: PanelProps & { close?: () => void }) {
	useSyncExternalStore(player.subscribe, player.snapshot);
	if (player.library && !player.belongsTo(person)) return null;
	const devices = player.devices();
	const personal = !player.listener && <PrivateQueue player={player} />;
	return (
		<section data-music-panel="" className={styles.player}>
			{session ? (
				<JukeboxPanel key={`${person}:${session}`} player={player} person={person} session={session}>
					{personal}
				</JukeboxPanel>
			) : (
				personal
			)}
			<div className={styles.utilities}>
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
				{devices && <OutputPicker devices={devices} />}
			</div>
			<div className={styles.access}>{children}</div>
		</section>
	);
}
export function Mini({ icon, visible, ...props }: PanelProps & { icon: ReactNode; visible: boolean }) {
	const { player } = props;
	useSyncExternalStore(player.subscribe, player.snapshot);
	const popup = usePopup();
	if (!visible && !popup.open) return null;
	const devices = player.devices();
	const phase = player.listener ? (player.sharedState?.phase ?? "loading") : player.phase;
	const indicator = phase === "buffering" || phase === "playing" ? phase : "idle";
	const state = {
		buffering: "Buffering",
		playing: "Playing",
		idle: phase === "loading" ? "Loading" : player.track ? "Paused" : "Idle",
	}[indicator];
	return (
		<Popover.Root popup={popup}>
			<Popover.Trigger
				aria-label={`Music · ${state}`}
				className={styles.note}
				onClick={(e) => {
					if (e.nativeEvent.isTrusted && !popup.open) void devices?.prepare(e.nativeEvent);
				}}
				data-music-toggle={indicator}
			>
				{icon}
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner side="top" align="end" sideOffset={8}>
					<Popover.Popup className={styles.mini} data-music-popup="">
						<Popover.Title className={styles.hidden}>Music</Popover.Title>
						<MusicPanel {...props} close={() => popup.onOpenChange(false)} />
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

export function Music({ player, person, providers }: { player: Player; person: string; providers: Provider[] }) {
	useSyncExternalStore(player.subscribe, player.snapshot);

	const state = useContext(RememberContext);
	const memory = state?.memory.person === person ? state.memory : undefined;
	const library = player.library;
	const generation = player.generation;
	if (library && !player.belongsTo(person)) return null;
	const count = library?.tracks.length;
	return (
		<div className={styles.panel} data-music={!library ? "setup" : count ? "player" : "empty"}>
			{!player.pairedWith(person) && <small>{audioRequired}</small>}
			{library ? (
				<section>
					<strong>
						{library.name} · {count} {count === 1 ? "track" : "tracks"}
					</strong>
					<div className={styles.actions}>
						{library.refresh && (
							<button type="button" disabled={!player.available || player.refreshing} onClick={player.refresh}>
								{player.refreshing ? "Refreshing…" : "Refresh Dropbox"}
							</button>
						)}
						<button type="button" onClick={player.disconnect}>
							Disconnect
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
		</div>
	);
}
