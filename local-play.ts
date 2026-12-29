import { selectedFiles } from "./local.ts";
import type { Track } from "./provider.ts";

export function localControl(track: Track, notify: () => void) {
	const file = selectedFiles.get(track);
	if (!file) return;
	const audio = new Audio();
	const url = URL.createObjectURL(file);
	const stop = new AbortController();
	const signal = stop.signal;
	for (const event of ["playing", "timeupdate", "pause", "ended", "error", "durationchange"])
		audio.addEventListener(event, notify, { signal });
	audio.src = url;
	return {
		audio,
		close() {
			stop.abort();
			audio.pause();
			audio.removeAttribute("src");
			audio.load();
			URL.revokeObjectURL(url);
		},
	};
}
