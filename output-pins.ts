export const output = Object.freeze({
	id: "git-pi-roam-audio-wjc2uisaqpisp",
	url: "https://github.com/anulman/pi-roam-audio",
	commit: "167c3a84130a127f7d0ef6955adaeb3e7fe18ede",
});
export const provider = Object.freeze({
	id: "git-pi-roam-voice-qh6hfixjg3hei",
	url: "https://github.com/anulman/pi-roam-voice",
	commit: "300036db3a94f8f7339dbe425f1085c8df842d58",
});

export const npmAudio = "npm-pi-roam-audio-sogc5c67vr76d";
export function isAudio(id: string) {
	return id === npmAudio || id === output.id;
}
