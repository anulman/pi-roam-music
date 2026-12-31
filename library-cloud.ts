import { lit, method, nul, obj, Server, str, union } from "@earendil-works/pi-roam/v1";
import { music } from "./plugin.ts";

const answer = union([str({ max: 1024 }), nul()]);
export const CloudConnection = music.remote(
	"cloud-connection",
	{
		version: 1,
		params: { tab: str({ min: 36, max: 36 }) },
		hostAddress: () => Server(),
		admission: obj({}),
		state: {},
		methods: {
			start: method(
				obj({ name: str({ min: 1, max: 64 }), client: str({ max: 64 }), folder: str({ max: 1024 }) }),
				answer,
			),
			finish: method(obj({ code: str({ min: 1, max: 4096 }), appFolder: lit(true) }), answer),
		},
	},
	{ linger: false },
);
