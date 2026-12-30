import { type ButtonHTMLAttributes, type ReactNode, useRef, useState } from "react";
import styles from "./player.module.css";
import type { Player } from "./player.ts";

const paths = {
	play: "M6 4 Q6 2 8 3 L21 11 Q22.5 12 21 13 L8 21 Q6 22 6 20Z",
	pause: "M5 4h5v16H5z M14 4h5v16h-5z",
	next: "M4 5v14l11-7z M16 5h3v14h-3z",
	previous: "M20 5v14L9 12z M5 5h3v14H5z",
	stop: "M5 5h14v14H5z",
	grip: "M8 4h3v3H8z M14 4h3v3h-3z M8 11h3v3H8z M14 11h3v3h-3z M8 18h3v3H8z M14 18h3v3h-3z",
	remove: "M5 6.5 6.5 5 12 10.5 17.5 5 19 6.5 13.5 12 19 17.5 17.5 19 12 13.5 6.5 19 5 17.5 10.5 12z",
	reset: "M4 3v8h8L8.6 7.6A6 6 0 1 1 6.4 15H4a8.2 8.2 0 1 0 3-9z",
};
export function Control({
	icon,
	children,
	...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { icon: keyof typeof paths; children: string }) {
	return (
		<button type="button" title={children} className={styles.control} data-action={icon} {...props}>
			<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
				<path d={paths[icon]} />
			</svg>
			<span className={styles.hidden}>{children}</span>
		</button>
	);
}

export function Sleeve({
	title,
	detail,
	status,
	shared = false,
}: {
	title: string;
	detail?: string;
	status: string;
	shared?: boolean;
}) {
	const seed = title.codePointAt(0) ?? 0;
	return (
		<div className={styles.sleeve}>
			<svg className={styles.cover} aria-hidden="true" viewBox="0 0 100 100" data-ink={(seed + title.length) % 4}>
				<rect width="100" height="100" fill="var(--paper)" />
				<circle cx={30 + (seed % 43)} cy="38" r="26" fill="var(--disc)" />
				<g transform={`rotate(${(seed % 20) - 10} 50 60)`}>
					<path d="M-20 35 Q16 64 50 48 T120 57V130H-20Z" fill="var(--ink)" />
					{[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => (
						<path
							key={i}
							d={`M-20 ${39 + i * 6} Q16 ${68 + i * 3} 50 ${52 + i * 5} T120 ${61 + i * 4}`}
							fill="none"
							stroke="var(--paper)"
							strokeWidth={1.65 - i * 0.09}
						/>
					))}
				</g>
			</svg>
			<div className={styles.caption}>
				<output className={styles.status}>{status}</output>
				<strong dir="auto" title={title} data-jukebox-title={shared ? "" : undefined}>
					{title}
				</strong>
				{detail && (
					<span dir="auto" title={detail} className={styles.detail}>
						{detail}
					</span>
				)}
			</div>
		</div>
	);
}

export function clock(seconds: number) {
	const whole = Math.floor(seconds);
	const mins = Math.floor(whole / 60);
	return `${mins >= 60 ? `${Math.floor(mins / 60)}:` : ""}${String(mins % 60).padStart(mins >= 60 ? 2 : 1, "0")}:${String(whole % 60).padStart(2, "0")}`;
}
export function Timeline({
	position,
	duration,
	shared = false,
	children,
}: {
	position: number;
	duration: number;
	shared?: boolean;
	children?: ReactNode;
}) {
	return (
		<div className={styles.timeline}>
			<div className={styles.track}>
				<span style={{ width: `${duration ? Math.min(100, (position / duration) * 100) : 0}%` }} />
				{children}
			</div>
			<time data-jukebox-clock={shared ? "" : undefined}>{clock(position)}</time>
			<time>{duration ? clock(duration) : "–:––"}</time>
		</div>
	);
}
export function NowPlaying({ player }: { player: Player }) {
	const token = player.seekToken;
	const drag = useRef<number | undefined>(undefined);
	const [preview, setPreview] = useState<{ token: number; value: number }>();
	const track = player.track;
	if (!track) return null;
	const duration = player.duration;
	const value = preview?.token === token && player.seekable ? preview.value : player.position;
	const byline = [track.artist, track.album].filter(Boolean).join(" · ");
	const cancel = () => {
		drag.current = undefined;
		setPreview(undefined);
	};
	const status =
		player.phase === "playing" ? "Playing" : player.phase === "error" ? "Unavailable" : player.loading || "Paused";
	return (
		<div data-now-playing="">
			<Sleeve
				title={track.title.trim() || track.filename?.trim() || "Untitled track"}
				detail={byline || `Track ${player.queue.current + 1} of ${player.queue.entries.length}`}
				status={status}
			/>
			<Timeline position={value} duration={duration}>
				<input
					type="range"
					aria-label="Seek in track"
					disabled={!player.seekable}
					min={0}
					max={duration || 1}
					step="0.1"
					value={Math.min(value, duration)}
					aria-valuetext={`${clock(value)} of ${duration ? clock(duration) : "–:––"}`}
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
			</Timeline>
		</div>
	);
}
