import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { filterTracks } from "./discovery.ts";
import { CloudSetup } from "./library-cloud-web.tsx";
import { LocalSetup } from "./library-local-web.tsx";
import { useLibraries } from "./library-web.tsx";
import styles from "./player.module.css";
import type { Player } from "./player.ts";
import type { Library, Track } from "./provider.ts";

type Directory = ReturnType<typeof useLibraries>;
type Named = Directory["libraries"][number];

function Setup({ person, connected }: { person: string; connected: (id: string) => void }) {
	const [name, setName] = useState("");
	const [source, setSource] = useState("");
	const label = name.trim();
	const invalid = /[/\\\p{Cc}\p{Cf}]/u.test(label);
	return (
		<section>
			<small>
				Only you can use a new library until you share it. Existing sources stay separate. Streaming reads
				recordings in small chunks. FLAC, canonical PCM WAV, MP3 and M4A require compatible browser and Audio
				support.
			</small>
			<label>
				Library name
				<input autoComplete="off" value={name} maxLength={64} onChange={(e) => setName(e.currentTarget.value)} />
			</label>
			<label>
				Library source
				<select value={source} onChange={(e) => setSource(e.currentTarget.value)}>
					<option value="">Choose a source…</option>
					<option value="local">Folder on this device</option>
					<option value="dropbox">Dropbox app folder</option>
				</select>
			</label>
			{invalid && <small>Use a name without slashes or control characters.</small>}
			{label && !invalid && source === "local" && (
				<LocalSetup key={label} name={label} connected={connected} reconnect={undefined} person={person} />
			)}
			{label && !invalid && source === "dropbox" && <CloudSetup key={label} name={label} connected={connected} />}
		</section>
	);
}

function Manage({ person, item, api }: { person: string; item: Named; api: Directory }) {
	const [invite, setInvite] = useState("");
	const [disconnect, setDisconnect] = useState(false);
	const [pending, setPending] = useState(false);
	const [failed, setFailed] = useState(false);
	const grants = item.grants ?? [];
	const recipient = invite.trim();
	const valid =
		recipient &&
		recipient !== person &&
		!grants.some((id) => id === recipient) &&
		!/[\s\p{Cc}\p{Cf}]/u.test(recipient);
	async function change(action: () => Promise<boolean>) {
		setFailed(false);
		setPending(true);
		try {
			if (!(await action())) setFailed(true);
			else {
				setInvite("");
				setDisconnect(false);
			}
		} catch {
			setFailed(true);
		} finally {
			setPending(false);
		}
	}
	return (
		<section>
			<small>
				People you add can browse and play every track, including future additions, on any signed-in device. Sharing
				a recording in a jukebox does not grant library access. Share only what you have permission to share.
				Revoking access stops new reads. It cannot retrieve audio already delivered.
			</small>
			{grants.map((id) => (
				<div className={styles.libraryRow} key={id}>
					<bdi>{id}</bdi>
					<button
						type="button"
						disabled={pending}
						onClick={() => void change(() => api.grant(item.id, id, false))}
					>
						Revoke
					</button>
				</div>
			))}
			{grants.length >= 64 ? (
				<small>Revoke access before adding more people (64 maximum).</small>
			) : (
				<>
					<label>
						Share with
						<input
							data-recipient=""
							type="text"
							autoComplete="off"
							autoCapitalize="off"
							spellCheck={false}
							maxLength={128}
							placeholder="Exact Pi person ID"
							value={invite}
							disabled={pending}
							onChange={(e) => setInvite(e.currentTarget.value)}
						/>
					</label>
					{!valid && (
						<small>
							Ask the person for their ID from Music settings. Use an ID that doesn’t already have access.
						</small>
					)}
					{valid && (
						<>
							<small>
								Give <bdi>{recipient}</bdi> access to <bdi>{item.name}</bdi>?
							</small>
							<button
								type="button"
								className={styles.primary}
								disabled={pending}
								onClick={() => void change(() => api.grant(item.id, recipient, true))}
							>
								Share library
							</button>
						</>
					)}
				</>
			)}
			{!item.online && item.kind === "local" && (
				<LocalSetup guard={item.guard} person={person} name={item.name} reconnect={item.id} connected={() => {}} />
			)}
			{item.kind === "dropbox" && (
				<small>
					Configured means Pi has a connection, not that Dropbox is reachable. If access was revoked or the folder
					renamed, disconnect and add a new private library. To revoke the app itself, remove it in Dropbox’s
					connected apps.
				</small>
			)}
			{disconnect ? (
				<>
					<strong>
						Disconnect <bdi>{item.name}</bdi> for everyone?
					</strong>
					<small>
						This removes the library and all access grants. Your original files are not deleted. Adding it again
						creates a private library.
					</small>
					<div className={styles.actions}>
						<button type="button" disabled={pending} onClick={() => setDisconnect(false)}>
							Cancel
						</button>
						<button type="button" disabled={pending} onClick={() => void change(() => api.remove(item.id))}>
							Disconnect for everyone
						</button>
					</div>
				</>
			) : (
				<button type="button" disabled={pending} onClick={() => setDisconnect(true)}>
					Disconnect library
				</button>
			)}
			{failed && <div role="alert">Could not save the change. Check access and try again.</div>}
		</section>
	);
}

export function Libraries({
	person,
	player,
	stopRestore,
}: {
	person: string;
	player: Player;
	stopRestore: () => void;
}) {
	const api = useLibraries();
	const full = api.libraries.filter((item) => item.owner === person).length >= 16;
	const [adding, setAdding] = useState(false);
	const [manage, setManage] = useState("");
	const [opening, setOpening] = useState("");
	const [error, setError] = useState("");
	const request = useRef<{ id: string; epoch: string } | undefined>(undefined);
	useLayoutEffect(
		() => () => {
			request.current = undefined;
		},
		[],
	);
	useLayoutEffect(() => {
		const pending = request.current;
		if (
			pending &&
			(!api.ready ||
				!api.libraries.some((item) => item.id === pending.id && item.epoch === pending.epoch && item.online))
		) {
			request.current = undefined;
			setOpening("");
			setError("Library changed or unavailable. Try opening it again.");
		}
	}, [api.ready, api.libraries]);
	async function open({ id, epoch }: Named) {
		if (request.current || player.library) return;
		const ticket = { id, epoch };
		request.current = ticket;
		setOpening(id);
		setError("");
		stopRestore();
		const generation = player.generation;
		try {
			const source = await api.open(id);
			if (!source) throw Error();
			if (request.current !== ticket) {
				source.dispose?.();
				return;
			}
			player.connect(person, source, generation);
			if (player.library !== source) throw Error();
		} catch {
			if (request.current === ticket)
				setError(
					"Could not open this library. Check that it is online, has playable tracks and you still have access.",
				);
		} finally {
			if (request.current === ticket) {
				request.current = undefined;
				setOpening("");
			}
		}
	}
	return (
		<section className={styles.panel} data-libraries="">
			<h3>Libraries</h3>
			<small>
				Your Pi person ID:{" "}
				<bdi data-person="" className={styles.identity}>
					{person}
				</bdi>
			</small>
			{!api.ready ? (
				<small>Waiting for your libraries…</small>
			) : (
				<>
					<small>
						Use these libraries across chats and devices. Playing here does not publish tracks to a chat.
					</small>
					{player.library && (
						<small>Close or disconnect the current player source before opening another library.</small>
					)}
					{api.libraries.map((item) => {
						const mine = person === item.owner;
						const active = player.library?.named === item.id;
						return (
							<section key={item.id} className={styles.libraryCard} data-library={item.id}>
								<strong>
									<bdi>{item.name}</bdi> ·{" "}
									{item.online ? (item.kind === "dropbox" ? "Configured" : "Online") : "Offline"}
								</strong>
								<small>
									{item.kind === "local" ? "Device folder" : "Dropbox"} ·{" "}
									{mine
										? item.grants?.length
											? `Shared with ${item.grants.length}`
											: "Private"
										: "Shared by "}
									{!mine && <bdi>{item.owner}</bdi>}
								</small>
								{api.libraries.some(
									(other) => other.id !== item.id && other.owner === item.owner && other.name === item.name,
								) && (
									<small>
										Library ID: <bdi>{item.id}</bdi>
									</small>
								)}
								<div className={styles.actions}>
									{active ? (
										<small>Open in player · Search tracks above</small>
									) : (
										<button
											type="button"
											disabled={!item.online || !!opening || !!player.library}
											onClick={() => void open(item)}
										>
											{opening === item.id ? "Opening…" : "Open library"}
										</button>
									)}
									{mine && (
										<button
											type="button"
											aria-expanded={manage === item.id}
											onClick={() => setManage(manage === item.id ? "" : item.id)}
										>
											Manage access
										</button>
									)}
								</div>
								{mine && manage === item.id && (
									<Manage key={item.guard} item={item} person={person} api={api} />
								)}
							</section>
						);
					})}
					{error && <div role="alert">{error}</div>}
					{full ? (
						<small>You own 16 libraries. Disconnect one before adding another.</small>
					) : (
						<button type="button" aria-expanded={adding} onClick={() => setAdding(!adding)}>
							{adding ? "Cancel setup" : "Add library"}
						</button>
					)}
					{!full && adding && (
						<Setup
							person={person}
							connected={(id) => {
								setAdding(false);
								setManage(id);
							}}
						/>
					)}
				</>
			)}
		</section>
	);
}

const pageSize = 20;
export function Browse({ player, library }: { player: Player; library: Library }) {
	const [query, setQuery] = useState("");
	const [page, setPage] = useState(0);
	const [message, setMessage] = useState("");
	const tracks = useMemo(() => filterTracks(library.tracks, { text: query, sort: "title" }), [library.tracks, query]);
	const start = page * pageSize;
	const [checking, setChecking] = useState(false);
	async function select(track: Track, event?: Event) {
		if (player.library !== library || !library.tracks.includes(track)) return;
		if (event) {
			if (event.isTrusted) void player.devices()?.prepare(event);
			setChecking(true);
			setMessage("");
			try {
				if (!(await player.playLibrary(track))) setMessage("Playback unavailable. Check access and audio output.");
			} catch {
				setMessage("Playback unavailable. Check access and audio output.");
			} finally {
				setChecking(false);
			}
		} else {
			const result = player.execute({ cmd: "append", ids: [track.id], revision: player.queue.revision });
			setMessage(
				"error" in result
					? "Could not add track. Check the player and queue."
					: `Added to queue (${player.queue.entries.length}).`,
			);
		}
	}
	return (
		<section data-library-browser="">
			<label>
				Search tracks
				<input
					type="search"
					autoComplete="off"
					placeholder="Title, artist or album"
					maxLength={120}
					value={query}
					onChange={(e) => {
						setQuery(e.currentTarget.value);
						setPage(0);
						setMessage("");
					}}
				/>
			</label>
			<small>
				{tracks.length
					? `${start + 1}–${Math.min(start + pageSize, tracks.length)} of ${tracks.length} · Play replaces your private queue.`
					: "No matching tracks."}
			</small>
			{checking ? <output>Checking playback…</output> : message && <output>{message}</output>}
			<div key={page} className={styles.libraryResults}>
				{tracks.slice(start, start + pageSize).map((track) => {
					const supported = player.playable(track);
					const disabled = checking || !supported || !player.available || !!player.listener;
					return (
						<div key={track.id} className={styles.libraryRow}>
							<span>
								<bdi>{track.title}</bdi>
								<small>
									<bdi>{[track.artist, track.album].filter(Boolean).join(" · ")}</bdi>
									{!supported && " Unsupported"}
								</small>
							</span>
							<button
								type="button"
								disabled={disabled}
								aria-label={`Play ${track.title}`}
								onClick={(event) => void select(track, event.nativeEvent)}
							>
								Play
							</button>
							<button
								type="button"
								disabled={disabled}
								aria-label={`Queue ${track.title}`}
								onClick={() => void select(track)}
							>
								Queue
							</button>
						</div>
					);
				})}
			</div>
			{tracks.length > pageSize && (
				<div className={styles.actions}>
					<button type="button" disabled={!page} onClick={() => setPage(page - 1)}>
						Previous page
					</button>
					<button type="button" disabled={start + pageSize >= tracks.length} onClick={() => setPage(page + 1)}>
						Next page
					</button>
				</div>
			)}
		</section>
	);
}
