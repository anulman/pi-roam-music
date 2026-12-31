export const output = Object.freeze({
	id: "git-pi-roam-audio-wjc2uisaqpisp",
	url: "https://github.com/anulman/pi-roam-audio",
	commit: "f4e9bac7f928b3923b041078f13ee6dd0be7b796",
});
export const provider = Object.freeze({
	id: "git-pi-roam-voice-qh6hfixjg3hei",
	url: "https://github.com/anulman/pi-roam-voice",
	commit: "49a0a6ed735b0d79e64af597ae4ad8af9ded7e51",
});

export const npmAudio = "npm-pi-roam-audio-sogc5c67vr76d";
export function isAudio(id: string) {
	return id === npmAudio || id === output.id;
}

export const previousAudio = "deca06d73c538bb9718dcd39d530d0f59107c11f";
const previousProvider = Object.freeze({ ...provider, commit: "33ab9faf376a7246dff14fba5a1ce401edb202f8" });

/** Audio 0.10.0 checks the top-level pair. Newer Audio checks both complete pairs independently. */
export function clientKey() {
	return Object.freeze({
		audio: previousAudio,
		npmAudio: "0.10",
		provider: previousProvider,
		current: Object.freeze({ audio: output.commit, npmAudio: "0.10", provider }),
	});
}
