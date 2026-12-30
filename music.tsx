import { Popover, usePopup } from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute, meRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { type ReactNode, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { filterTracks, type Search } from "./discovery.ts";
import { local } from "./local.ts";
import { LockScreen, NowPlaying } from "./now-playing.tsx";
import { OutputPicker } from "./output-picker.tsx";
import styles from "./player.module.css";
import type { Player } from "./player.ts";
import type { Provider, SourceProps, Track } from "./provider.ts";
import { RememberContext } from "./providers/cloud/remember.tsx";
import { batchLimit } from "./queue.ts";
import { readTags } from "./tags.ts";
import { VoiceStatus } from "./voice-status.tsx";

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
			<h3>Files on this device</h3>
			<small>Choose audio you own, including synced Dropbox files. Audio stays on this device.</small>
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

function Sources({ providers, connect }: { providers: Provider[] } & SourceProps) {
	const [id, setId] = useState("");
	const Selected = providers.find((provider) => provider.id === id)?.Setup;
	return (
		<>
			<Files connect={connect} />
			<section>
				<h3>Connect a library</h3>
				<small>Tab only unless you choose Remember Dropbox. Reloading clears the queue.</small>
				<select aria-label="Library provider" value={id} onChange={(event) => setId(event.currentTarget.value)}>
					<option value="">Choose a provider…</option>
					{providers.map((p) => (
						<option key={p.id} value={p.id}>
							{p.name}
						</option>
					))}
				</select>
				{Selected && <Selected key={id} connect={connect} />}
			</section>
		</>
	);
}

function Controls({ player }: { player: Player }) {
	const active = player.phase === "playing" || player.phase === "loading";
	return (
		<>
			{active ? (
				<button type="button" onClick={() => player.pause()}>
					{player.phase === "loading" ? "Cancel" : "Pause"}
				</button>
			) : (
				<button type="button" className={styles.primary} onClick={player.play}>
					{player.phase === "talking" ? "Resume" : player.phase === "error" ? "Retry" : "Play"}
				</button>
			)}
			{player.phase === "playing" && (
				<button type="button" onClick={() => player.pause(true)}>
					Talk
				</button>
			)}
			{player.queue.entries[player.queue.current + 1] && player.queue.current >= 0 && (
				<button type="button" onClick={() => player.execute({ cmd: "next" })}>
					Next
				</button>
			)}
		</>
	);
}

export function Mini({ player, person, icon }: { player: Player; person: string; icon: ReactNode }) {
	useSyncExternalStore(player.subscribe, player.snapshot);
	const popup = usePopup();
	const devices = player.devices();
	if (!player.belongsTo(person)) return null;
	const active = player.phase === "playing" && !player.waitingForOutput;
	const state = active ? "Playing" : player.phase === "loading" ? "Loading" : player.track ? "Paused" : "Idle";
	const count = player.queue.entries.length;
	return (
		<Popover.Root popup={popup}>
			<Popover.Trigger
				aria-label={`Music · ${state}`}
				className={styles.note}
				onClick={(e) => {
					if (e.nativeEvent.isTrusted && !popup.open) void devices?.prepare(e.nativeEvent);
				}}
				data-music-toggle={active ? "playing" : "idle"}
			>
				{icon}
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner side="top" align="end" sideOffset={8}>
					<Popover.Popup className={styles.mini} data-music-popup="">
						<Popover.Title className={styles.popupHeading}>
							{player.track ? "Now playing" : "Music"}
						</Popover.Title>
						{player.track && <NowPlaying player={player} compact />}
						{player.error && <span className={styles.reason}>{player.error}</span>}
						{player.loading && <small>{player.loading}</small>}
						<div className={styles.actions}>
							{(player.track || count > 0) && <Controls player={player} />}
							<button
								type="button"
								onClick={() => {
									popup.onOpenChange(false);
									openModalRoute(MeModalRoute, meRoute.format({ kind: "section", name: "music" }));
								}}
							>
								Music settings
							</button>
						</div>
						{devices && <OutputPicker devices={devices} />}
						{count > 0 && (
							<details>
								<summary>Queue ({count})</summary>
								<div className={styles.cues}>
									{player.queue.entries.map((track, i) => (
										<button
											type="button"
											key={`${i}:${track.id}`}
											aria-current={player.queue.current === i ? "true" : undefined}
											onClick={() => void player.select(i)}
										>
											{i + 1}. {track.title || track.filename || "Untitled track"}
										</button>
									))}
								</div>
							</details>
						)}
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

export function Music({
	player,
	person,
	providers,
	access,
}: {
	access: ReactNode;
	player: Player;
	person: string;
	providers: Provider[];
}) {
	useSyncExternalStore(player.subscribe, player.snapshot);

	const state = useContext(RememberContext);
	const memory = state?.memory.person === person ? state.memory : undefined;
	const saved =
		memory?.value && state ? (
			<section>
				<small>
					{memory.message ||
						(player.library?.remembered
							? "Dropbox remembered. Disconnect until reload, or forget to stop restoring."
							: "Dropbox saved. Disconnect lasts until reload.")}
				</small>
				{!player.library && (!memory.needsCode || memory.loading) && (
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
			</section>
		) : null;
	const generation = player.generation;
	const library = player.library;
	if (!library)
		return (
			<div className={styles.panel} data-music="setup">
				{access}
				{saved}
				<Sources
					key={memory?.epoch}
					providers={providers}
					connect={(source) => {
						memory?.stop();
						if (source.remembered && memory) void memory.connect(source, generation);
						else player.connect(person, source, generation);
					}}
				/>
				<VoiceStatus player={player} person={person} />
			</div>
		);
	if (!player.belongsTo(person)) return null;
	if (!library.tracks.length)
		return (
			<section className={styles.panel} data-music="empty">
				{access}
				<h3>{library.name} connected</h3>
				<VoiceStatus player={player} person={person} />
				<small>Add audio files to the Dropbox app folder, then refresh.</small>
				<output>{player.error}</output>
				<button
					type="button"
					className={styles.primary}
					onClick={player.refresh}
					disabled={player.phase === "loading"}
				>
					{player.phase === "loading" ? "Refreshing…" : "Refresh"}
				</button>
				{saved}
				<button type="button" onClick={player.disconnect}>
					Disconnect
				</button>
			</section>
		);
	return (
		<div className={styles.panel} data-music="player">
			{player.queueMessage && <small data-queue-status>{player.queueMessage}</small>}
			<small>
				{library.name} · {library.tracks.length} {library.tracks.length === 1 ? "track" : "tracks"}
			</small>
			{player.track && (
				<section>
					<NowPlaying player={player} />
					<output>
						{player.error ||
							{
								loading: player.loading,
								playing: "Playing",
								paused: "Paused",
								talking: "Paused for conversation",
								idle: "",
								error: "",
							}[player.phase]}
					</output>
					<div className={styles.actions}>
						<Controls player={player} />
					</div>
				</section>
			)}
			{library.refresh && (
				<>
					<button type="button" disabled={player.refreshing} onClick={player.refresh}>
						{player.refreshing ? "Refreshing…" : "Refresh Dropbox"}
					</button>
					{player.refreshMessage && <output>{player.refreshMessage}</output>}
				</>
			)}
			<VoiceStatus player={player} person={person} />
			<LockScreen person={person} />
			{access}
			<Catalog player={player} tracks={library.tracks} />
			{saved}
			<button type="button" onClick={player.disconnect}>
				Disconnect
			</button>
		</div>
	);
}

function Label({ track }: { track: Track }) {
	const info = [
		track.artist,
		track.album ?? track.directory,
		track.disc && `Disc ${track.disc}`,
		track.track && `#${track.track}`,
		track.type?.toUpperCase(),
	]
		.filter(Boolean)
		.join(" · ");
	return (
		<>
			<span>{track.title}</span>
			{info && <small>{info}</small>}
		</>
	);
}

function Catalog({ player, tracks }: { player: Player; tracks: readonly Track[] }) {
	const [view, setView] = useState<"library" | "queue">("library");
	const [search, setSearch] = useState<Search>({});
	const [shown, setShown] = useState(30);
	const [notice, setNotice] = useState("");
	const { entries, current, revision } = player.queue;
	const matches = useMemo(() => filterTracks(tracks, search), [tracks, search]);
	const queue = view === "queue";
	const rows = queue ? entries : matches;
	function add(cmd: "append" | "insertNext" | "replace", selected: readonly Track[], start = false) {
		const result = player.execute({ cmd, ids: selected.map((t) => t.id), revision });
		if ("error" in result) {
			setNotice(result.error === "full" ? "Queue limit: 1,000 tracks." : "The queue changed. Try again.");
			return;
		}
		if (start) void player.select(0);
		else if (cmd === "replace") switchTo("queue");
		setNotice(cmd === "replace" ? "" : cmd === "append" ? "Added to queue." : "Added next.");
	}
	function switchTo(tab: "library" | "queue") {
		setView(tab);
		setShown(30);
		setNotice("");
	}
	function change(filters: Search) {
		setSearch({ ...search, ...filters });
		setShown(30);
		setNotice("");
	}
	return (
		<section>
			<div className={styles.actions}>
				<button type="button" aria-pressed={!queue} onClick={() => switchTo("library")}>
					Library
				</button>
				<button type="button" aria-pressed={queue} onClick={() => switchTo("queue")}>
					Queue ({entries.length})
				</button>
			</div>
			{queue ? (
				entries.length > 0 && (
					<div className={styles.actions}>
						{current < 0 && (
							<button
								type="button"
								className={styles.primary}
								onClick={() => player.execute({ cmd: "start", revision })}
							>
								Start queue
							</button>
						)}
						<button type="button" onClick={() => player.execute({ cmd: "clear", revision })}>
							Clear queue
						</button>
					</div>
				)
			) : (
				<>
					<input
						type="search"
						aria-label="Search music"
						placeholder="Title, artist, folder, format…"
						value={search.text ?? ""}
						maxLength={100}
						onChange={(e) => change({ text: e.currentTarget.value })}
					/>
					<details>
						<summary>Filter and sort</summary>
						<div className={styles.filters}>
							{(["artist", "album", "directory", "type"] as const).map((key) => (
								<label key={key}>
									{{ artist: "Artist", album: "Album", directory: "Folder", type: "Format" }[key]}
									<input
										value={search[key] ?? ""}
										maxLength={100}
										onChange={(e) => change({ [key]: e.currentTarget.value })}
									/>
								</label>
							))}
							<label>
								Order
								<select
									value={search.sort ?? "album"}
									onChange={(e) => change({ sort: e.currentTarget.value as Search["sort"] })}
								>
									<option value="album">Album · disc · track</option>
									<option value="title">Title</option>
									<option value="artist">Artist</option>
								</select>
							</label>
							<button
								type="button"
								onClick={() => {
									setSearch({});
									setShown(30);
									setNotice("");
								}}
							>
								Reset filters
							</button>
						</div>
					</details>
					{matches.length > batchLimit ? (
						<small>
							{matches.length} results. Narrow to {batchLimit} or fewer to queue all.
						</small>
					) : (
						matches.length > 0 && (
							<div className={styles.actions}>
								<button type="button" onClick={() => add("replace", matches, true)}>
									Play {matches.length}
								</button>
								<button type="button" onClick={() => add("replace", matches)}>
									Replace queue
								</button>
								<button type="button" onClick={() => add("append", matches)}>
									Add {matches.length} to queue
								</button>
							</div>
						)
					)}
				</>
			)}
			{notice && <output>{notice}</output>}
			<section className={styles.tracks}>
				{!rows.length && (queue ? "Your queue is empty." : "No matches.")}
				{rows.slice(0, shown).map((track, position) => (
					<div key={`${view}:${position}:${track.id}`} className={styles.line}>
						<button
							type="button"
							className={styles.row}
							aria-pressed={queue ? position === current : track === player.track}
							onClick={() =>
								queue ? player.execute({ cmd: "start", position, revision }) : player.playOnly(track)
							}
						>
							<Label track={track} />
						</button>
						{queue ? (
							<>
								<button
									type="button"
									disabled={position === 0}
									aria-label={`Move ${track.title} up`}
									onClick={() => player.execute({ cmd: "move", position, to: position - 1, revision })}
								>
									↑
								</button>
								<button
									type="button"
									disabled={position === entries.length - 1}
									aria-label={`Move ${track.title} down`}
									onClick={() => player.execute({ cmd: "move", position, to: position + 1, revision })}
								>
									↓
								</button>
								<button
									type="button"
									aria-label={`Remove ${track.title}`}
									onClick={() => player.execute({ cmd: "remove", position, revision })}
								>
									×
								</button>
							</>
						) : (
							<>
								<button
									type="button"
									aria-label={`Queue ${track.title} next`}
									onClick={() => add("insertNext", [track])}
								>
									Next
								</button>
								<button
									type="button"
									aria-label={`Append ${track.title}`}
									onClick={() => add("append", [track])}
								>
									+
								</button>
							</>
						)}
					</div>
				))}
				{rows.length > shown && (
					<button type="button" onClick={() => setShown(shown + 30)}>
						Show more
					</button>
				)}
			</section>
		</section>
	);
}
