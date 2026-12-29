import { bool, obj, plugin, Server } from "@earendil-works/pi-roam/v1";
export const debug = plugin("anulman.debug");
export const Proof = plugin("anulman.music").remote("debug-proof", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	state: { trusted: bool() },
	methods: {},
	admission: obj({}),
});
