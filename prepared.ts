import { captureDiagnostics } from "./diagnostics.ts";

function silence() {
	const data = new Uint8Array(44 + 2000);
	const wav = new DataView(data.buffer);
	wav.setUint32(0, 0x52494646);
	wav.setUint32(4, data.length - 8, true);
	wav.setUint32(8, 0x57415645);
	wav.setUint32(12, 0x666d7420);
	wav.setUint32(16, 16, true);
	wav.setUint16(20, 1, true);
	wav.setUint16(22, 1, true);
	wav.setUint32(24, 8000, true);
	wav.setUint32(28, 16000, true);
	wav.setUint16(32, 2, true);
	wav.setUint16(34, 16, true);
	wav.setUint32(36, 0x64617461);
	wav.setUint32(40, data.length - 44, true);
	return new Blob([data], { type: "audio/wav" });
}

function playbackState(audio: HTMLAudioElement) {
	try {
		return (audio.ownerDocument?.defaultView?.navigator ?? globalThis.navigator)?.mediaSession?.playbackState;
	} catch {
		return undefined;
	}
}

export class PreparedAudio {
	#audio?: HTMLAudioElement;
	#url = URL.createObjectURL(silence());
	#ready = false;
	#paused = false;
	#parked = false;
	claimPause() {
		const proven = this.#paused;
		this.#paused = false;
		return this.#audio?.paused === true && this.#ready && proven && playbackState(this.#audio) === "paused";
	}

	#timer?: ReturnType<typeof setTimeout>;
	constructor(audio = new Audio(), ready?: () => void) {
		this.#audio = audio;
		const trace = captureDiagnostics();
		try {
			audio.src = this.#url;
			this.#timer = setTimeout(() => {
				trace("music.prepare.abort.timeout");
				this.dispose();
			}, 1500);
			void audio
				.play()
				.then(() => {
					if (this.#audio !== audio) return;
					const before = playbackState(audio);
					const playing = !audio.paused;
					audio.pause();
					this.#paused =
						playing &&
						before !== undefined &&
						before !== "paused" &&
						audio.paused &&
						playbackState(audio) === "paused";
					if (playing && audio.paused && audio.muted === false) {
						audio.muted = true;
						this.#parked = audio.muted;
					}
					this.#release();
					this.#ready = true;
					trace("music.prepare.prime");
					ready?.();
				})
				.catch(() => {
					trace("music.prepare.abort.denied");
					this.dispose();
				});
		} catch {
			this.dispose();
			trace("music.prepare.abort.failed");
		}
	}
	#release() {
		clearTimeout(this.#timer);
		if (this.#url) URL.revokeObjectURL(this.#url);
		this.#url = "";
	}
	dispose = () => {
		const audio = this.#audio;
		this.#audio = undefined;
		this.#release();
		if (audio) {
			audio.pause();
			audio.removeAttribute("src");
			audio.load();
		}
	};
	get primed() {
		return this.#ready && this.#audio?.paused;
	}
	take() {
		if (!this.#ready || !this.#audio?.paused) return;
		const audio = this.#audio;
		if (this.#parked && audio.muted) {
			try {
				audio.muted = false;
				if (audio.muted) return;
			} catch {
				return;
			}
		}
		this.#audio = undefined;
		return audio;
	}
}
