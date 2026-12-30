import { useRef, useState } from "react";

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
