export type VoiceActivity = { readonly userSpeaking: boolean; readonly agentSpeaking: boolean };
const hold = 350;

export class SpeechPolicy {
	available = false;
	#speaking = false;
	enabled = false;
	quiet = false;
	#release?: ReturnType<typeof setTimeout>;
	#notify: () => void;
	constructor(notify: () => void) {
		this.#notify = notify;
	}
	activity(value: VoiceActivity | undefined) {
		this.available = typeof value?.userSpeaking === "boolean" && typeof value.agentSpeaking === "boolean";
		this.#speaking = this.available && !!(value?.userSpeaking || value?.agentSpeaking);
		this.configure(this.enabled);
	}
	configure(enable: boolean) {
		this.enabled = enable && this.available;
		if (!this.enabled || this.#speaking) {
			clearTimeout(this.#release);
			this.#release = undefined;
			this.quiet = this.enabled && this.#speaking;
		} else if (this.quiet && !this.#release)
			this.#release = setTimeout(() => {
				this.#release = undefined;
				this.quiet = false;
				this.#notify();
			}, hold);
		this.#notify();
	}
}
