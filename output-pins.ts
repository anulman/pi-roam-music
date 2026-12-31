export const output = Object.freeze({
	id: "git-pi-roam-audio-wjc2uisaqpisp",
	url: "https://github.com/anulman/pi-roam-audio",
	commit: "deca06d73c538bb9718dcd39d530d0f59107c11f",
});
export const provider = Object.freeze({
	id: "git-pi-roam-voice-qh6hfixjg3hei",
	url: "https://github.com/anulman/pi-roam-voice",
	commit: "33ab9faf376a7246dff14fba5a1ce401edb202f8",
});

export const npmAudio = "npm-pi-roam-audio-sogc5c67vr76d";
export function isAudio(id: string) {
	return id === npmAudio || id === output.id;
}
