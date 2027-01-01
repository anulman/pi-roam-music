import type { SourcesListing } from "@earendil-works/pi-roam/v1/server";
import { isAudio, npmAudio, output, previousAudio, releasedAudio } from "./output-pins.ts";

export function audioSource(list: SourcesListing) {
	if (list.kind !== "ready") return;
	const matches = list.sources.filter((row) => isAudio(row.repository));
	const row = matches[0];
	if (
		matches.length !== 1 ||
		!row?.admitted ||
		row.shadows.length ||
		row.case !== "current" ||
		row.state.kind !== "ready" ||
		row.pending !== null ||
		row.wanted !== null
	)
		return;
	const artifact = row.running;
	if (row.repository === npmAudio) {
		if (artifact?.kind !== "npm" || artifact.name !== "pi-roam-audio" || row.source !== "npm:pi-roam-audio") return;
		const patch = /^0\.10\.(0|[1-9]\d*)$/.exec(artifact.version);
		return patch && Number.isSafeInteger(Number(patch[1])) ? row : undefined;
	}
	if (
		row.pinned &&
		row.source === "git:github.com/anulman/pi-roam-audio" &&
		artifact?.kind === "git" &&
		artifact.ref.kind === "commit" &&
		artifact.url === "https://github.com/anulman/pi-roam-audio" &&
		(artifact.commit === output.commit || artifact.commit === releasedAudio || artifact.commit === previousAudio)
	)
		return row;
}
export function approvedAudio(list: SourcesListing) {
	return !!audioSource(list);
}
