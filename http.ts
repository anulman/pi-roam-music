import { contribute, type FacetHost, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { Http } from "@earendil-works/pi-roam/v1/server";
import { origins } from "./origins.ts";
import { music } from "./plugin.ts";

export function allowProviders(host: FacetHost<PiRoamPrincipal>) {
	const csp = {
		"connect-src": ["https://api.dropboxapi.com", "https://content.dropboxapi.com", ...origins],
	};
	contribute(host, music.id("providers"), (self) =>
		self.contribute(Http, {
			csp,
			routes: {},
		}),
	);
}
