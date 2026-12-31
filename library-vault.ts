import { obj } from "@earendil-works/pi-roam/v1";
import { music } from "./plugin.ts";
// A fixed binding for server custody only. No library data or permissions live on this Thing.
export const LibraryVault = music.thing("library-vault", {
	version: 1,
	seed: { name: "Music connections", input: {} },
	input: obj({}),
	ticks: {},
});
