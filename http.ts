import { contribute, type FacetHost, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { Http } from "@earendil-works/pi-roam/v1/server";
import { origins } from "./origins.ts";
import { music } from "./plugin.ts";

import { serve } from "./stream-worker.ts";
export function allowAudio(host: FacetHost<PiRoamPrincipal>) {
	const csp = {
		"media-src": ["blob:"],
		"frame-src": ["'self'"],
		"connect-src": ["https://api.dropboxapi.com", "https://content.dropboxapi.com", ...origins],
	};
	contribute(host, music.id("audio"), (self) =>
		self.contribute(Http, {
			csp,
			routes: {
				[`GET ${music.route("stream/frame")}`]: {
					public: true,
					handler: async () => ({
						kind: "html",
						body: "<!doctype html><title>Music</title><body></body>",
						headers: {
							"Cache-Control": "no-store",
							"Content-Security-Policy":
								"default-src 'none'; media-src 'self' blob:; frame-ancestors 'self';worker-src 'self'",
							"X-Frame-Options": "SAMEORIGIN",
						},
					}),
				},
				[`GET ${music.route("stream/bridge.js")}`]: {
					public: true,
					handler: async () => ({
						kind: "html",
						body: `(${serve.toString()})(self)`,
						headers: {
							"Content-Type": "text/javascript",
							"Cache-Control": "no-store",
							"Content-Security-Policy": "default-src 'none'",
						},
					}),
				},
				[`GET ${music.route("stream/item")}/*`]: {
					public: true,
					handler: async () => ({ kind: "error", status: 410 }),
				},
			},
		}),
	);
}
