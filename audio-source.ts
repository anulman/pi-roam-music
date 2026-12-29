import type { SourcesListing } from "@earendil-works/pi-roam/v1/server";
import { audioRepository } from "./output-registry.ts";

const url = "https://github.com/anulman/pi-roam-audio";
const revision = "cfd117fc63f18bd23b538285d1e76d5dd6405f0b";

export function approvedAudio(list: SourcesListing) {
	if (list.kind !== "ready") return false;
	const matches = list.sources.filter(({ repository }) => repository === audioRepository);
	const source = matches[0];
	return (
		matches.length === 1 &&
		source?.admitted === true &&
		source.pinned &&
		source.case === "current" &&
		source.state.kind === "ready" &&
		source.pending === null &&
		source.running?.kind === "git" &&
		source.running.ref.kind === "commit" &&
		source.running.url === url &&
		source.running.commit === revision
	);
}
