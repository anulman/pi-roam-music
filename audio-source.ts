import type { SourcesListing } from "@earendil-works/pi-roam/v1/server";
import { output, provider } from "./output-pins.ts";

export function approvedAudio(list: SourcesListing) {
	if (list.kind !== "ready") return false;
	return [output, provider].every(({ id, url, commit }) => {
		const matches = list.sources.filter(({ repository }) => repository === id);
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
			source.running.commit === commit
		);
	});
}
