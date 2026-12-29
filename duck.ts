export type VoiceActivity = { readonly userSpeaking: boolean; readonly agentSpeaking: boolean };
const hold = 350;

export function setLevel(gain: AudioParam, quiet: boolean, time: number) {
	gain.setTargetAtTime(quiet ? 0.2 : 1, time, quiet ? 0.012 : 0.085);
}

export class SpeechGain {
	available = false;
	#speaking = false;
	enabled = false;
	quiet = false;
	message = "";

	#context?: AudioContext;
	#gain?: GainNode;
	#source?: MediaElementAudioSourceNode;

	#release?: ReturnType<typeof setTimeout>;
	#notify: () => void;
	#stateChanged: () => void;
	constructor(notify: () => void, stateChanged: () => void) {
		this.#notify = notify;
		this.#stateChanged = stateChanged;
	}
	#level(quiet: boolean) {
		if (this.quiet === quiet) return;
		this.quiet = quiet;
		if (this.#gain && this.#context) setLevel(this.#gain.gain, quiet, this.#context.currentTime);
		this.#notify();
	}
	activity(value: VoiceActivity | undefined) {
		const available = typeof value?.userSpeaking === "boolean" && typeof value.agentSpeaking === "boolean";
		const changed = available !== this.available;
		this.available = available;
		this.#speaking = available && !!(value?.userSpeaking || value?.agentSpeaking);
		if (!available && this.enabled) {
			this.disable();
			return;
		}
		if (this.enabled) this.#sync();
		if (changed) this.#notify();
	}
	#sync() {
		if (this.#speaking) {
			clearTimeout(this.#release);
			this.#release = undefined;
			this.#level(true);
		} else if (this.quiet && !this.#release)
			this.#release = setTimeout(() => {
				this.#release = undefined;
				this.#level(false);
			}, hold);
	}
	enable(defer = false) {
		if (this.enabled || !this.available) return;
		this.message = "";
		try {
			if (typeof AudioContext !== "function") throw Error();
			if (!defer) this.#open();
			this.enabled = true;
			this.#sync();
		} catch {
			this.dispose();
			this.message = "Web Audio is unavailable. Use Talk to pause manually.";
		}
		this.#notify();
	}
	#cancelRelease() {
		clearTimeout(this.#release);
		this.#release = undefined;
	}
	disable() {
		this.#cancelRelease();
		this.enabled = false;
		this.message = "";
		this.#level(false);
		if (!this.#source) this.#close();
		this.#notify();
	}
	#open() {
		if (!this.#context) {
			const context = new AudioContext();
			this.#context = context;
			this.#gain = context.createGain();
			this.#gain.connect(context.destination);
			if (typeof context.createMediaElementSource !== "function") throw Error();
			this.#gain.gain.value = this.quiet ? 0.2 : 1;
			context.onstatechange = () => {
				if (this.#context === context && this.#source) this.#stateChanged();
			};
		}
	}
	attach(audio: HTMLAudioElement) {
		if (this.enabled) this.#open();
		if (!this.enabled || !this.#context || !this.#gain || this.#source) return;
		this.#source = this.#context.createMediaElementSource(audio);
		this.#source.connect(this.#gain);
	}
	get state(): string | undefined {
		return this.#source ? this.#context?.state : undefined;
	}
	get canAttachWithoutOpening() {
		return this.state === "running" || (!this.enabled && !this.#source);
	}
	get suspended() {
		return !!this.#source && this.#context?.state !== "running";
	}
	async unlock() {
		const context = this.#context;
		if (!context || context.state === "running") return;
		if ((context.state as string) === "interrupted" || context.state === "closed")
			throw new DOMException("Audio interrupted", "NotAllowedError");
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([
				context.resume(),
				new Promise((_, reject) => {
					timer = setTimeout(reject, 1500);
				}),
			]);
			if ((context.state as string) !== "running") throw Error();
		} catch {
			throw new DOMException("Tap Play", "NotAllowedError");
		} finally {
			clearTimeout(timer);
		}
	}
	detach() {
		this.#source?.disconnect();
		this.#source = undefined;
		if (!this.enabled) this.#close();
	}
	#close() {
		this.#gain?.disconnect();
		this.#gain = undefined;
		if (this.#context) {
			this.#context.onstatechange = null;
			void this.#context.close().catch(() => {});
			this.#context = undefined;
		}
	}
	dispose() {
		this.#cancelRelease();
		this.enabled = false;
		this.quiet = false;
		this.message = "";
		this.detach();
	}
}
