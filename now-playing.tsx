import { bool } from "@earendil-works/pi-roam/v1";
import { plugin, slotOf, useHost } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { MusicSession } from "./media-session.ts";
import styles from "./player.module.css";
import type { Player } from "./player.ts";
import type { Track } from "./provider.ts";

function title(track: Track) {
	return track.title.trim() || track.filename?.trim() || "Untitled track";
}
function clock(seconds: number) {
	const whole = Math.floor(seconds);
	const mins = Math.floor(whole / 60);
	return `${mins >= 60 ? `${Math.floor(mins / 60)}:` : ""}${String(mins % 60).padStart(mins >= 60 ? 2 : 1, "0")}:${String(whole % 60).padStart(2, "0")}`;
}
export function NowPlaying({ player, compact = false }: { player: Player; compact?: boolean }) {
	const token = player.seekToken;
	const drag = useRef<number | undefined>(undefined);
	const [preview, setPreview] = useState<{ token: number; value: number }>();
	const [, redraw] = useState(0);
	const running = player.phase === "playing" && !player.waitingForOutput;
	useEffect(() => {
		if (!running) return;
		const timer = setInterval(() => {
			if (!document.hidden) redraw((n) => n + 1);
		}, 500);
		return () => clearInterval(timer);
	}, [running]);
	const track = player.track;
	if (!track) return null;
	const duration = player.duration;
	const value = preview?.token === token && player.seekable ? preview.value : player.position;
	const byline = [track.artist, track.album].filter(Boolean).join(" · ");
	const elapsed = clock(value),
		total = duration ? clock(duration) : "–:––";
	const cancel = () => {
		drag.current = undefined;
		setPreview(undefined);
	};
	return (
		<div className={styles.now} data-now-playing={compact ? "compact" : "full"}>
			{!compact && <small>Now playing</small>}
			<div className={styles.caption}>
				<strong>{title(track)}</strong>
				{byline && <span>{byline}</span>}
			</div>
			<div className={styles.timeline}>
				<time>{elapsed}</time>
				<input
					type="range"
					aria-label="Seek in track"
					disabled={!player.seekable}
					min={0}
					max={duration || 1}
					step="0.1"
					value={Math.min(value, duration)}
					aria-valuetext={`${elapsed} of ${total}`}
					onPointerDown={(e) => {
						drag.current = token;
						e.currentTarget.setPointerCapture?.(e.pointerId);
					}}
					onPointerCancel={cancel}
					onBlur={cancel}
					onChange={(e) => {
						const seconds = e.currentTarget.valueAsNumber;
						if (drag.current === undefined) player.seek(seconds, token);
						else setPreview({ token: drag.current, value: seconds });
					}}
					onPointerUp={(e) => {
						const start = drag.current;
						cancel();
						if (start !== undefined) player.seek(e.currentTarget.valueAsNumber, start);
					}}
				/>
				<time>{total}</time>
			</div>
		</div>
	);
}
const setting = plugin("anulman.music").pageSlot<boolean>("lock-screen", {
	initial: true,
	stored: { version: 1, schema: bool() },
});
function useLock(person: string) {
	const host = useHost();
	const slot = useMemo(() => slotOf(host, setting, person), [host, person]);
	const ready = useSyncExternalStore(slot.subscribe, slot.ready);
	const on = useSyncExternalStore(slot.subscribe, slot.read);
	return { slot, ready, on };
}
export function LockScreen({ person }: { person: string }) {
	const { slot, ready, on } = useLock(person);
	const [unsaved, setUnsaved] = useState(false);
	if (!("mediaSession" in navigator) || typeof MediaMetadata !== "function") return null;
	return (
		<section>
			<button
				type="button"
				role="switch"
				aria-checked={ready && on}
				disabled={!ready}
				data-lock-screen
				onClick={() => setUnsaved(!slot.set(!on))}
			>
				Lock screen controls · {!ready ? "Checking…" : on ? "On" : "Off"}
			</button>
			<small>
				{on
					? "Turn off to hide Music’s track details from the lock screen and connected displays."
					: "Music won’t send track details to this device’s media controls."}
				{unsaved && " Not saved in this browser."}
			</small>
		</section>
	);
}
export function MediaBridge({ person, player }: { person: string; player: Player }) {
	const { ready, on } = useLock(person);
	useLayoutEffect(() => {
		if (!ready || !on) return;
		const session = new MusicSession();
		const sync = () => {
			const track = player.track,
				key = player.mediaClaim,
				request = player.mediaKey;
			const data =
				track && key && request && player.belongsTo(person)
					? {
							key,
							title: track.title,
							filename: track.filename,
							artist: track.artist,
							album: track.album,
							position: player.position,
							duration: player.duration,
							playing: player.phase === "playing" && !player.waitingForOutput,
							seekable: player.seekable,
						}
					: undefined;
			session.update(
				data,
				(action, seconds) => {
					if (key && request) player.remote(request, action, seconds, () => session.owns(key));
				},
				player.mediaWindow,
			);
		};
		const off = player.subscribe(sync);
		const offPosition = player.observePosition(() => {
			if (session.owns(player.mediaClaim)) sync();
		});
		sync();
		return () => {
			offPosition();
			player.releaseRemote();
			off();
			session.dispose();
		};
	}, [on, ready, person, player]);
	return null;
}
