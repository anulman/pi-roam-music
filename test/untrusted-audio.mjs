import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

export const untrustedAudio = mkdtempSync(join(tmpdir(), "untrusted-audio-"));
after(() => rmSync(untrustedAudio, { recursive: true, force: true }));
writeFileSync(
	join(untrustedAudio, "plugin.json"),
	JSON.stringify({
		name: "anulman.audio",
		title: "Untrusted Audio",
		version: "0.0.0",
		description: "Matches the dependency name but has no verified playback route.",
	}),
);
writeFileSync(
	join(untrustedAudio, "server.ts"),
	`import {defineFacet, plugin} from "@earendil-works/pi-roam/v1";
	export default defineFacet((host) => {
		host.serve(plugin("anulman.audio").registry("queues", {version:1}), {compose: () => ({ sessions: () => undefined })});
	});`,
);
