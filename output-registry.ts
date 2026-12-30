import {
	bool,
	type FacetHost,
	method,
	obj,
	type PiRoamPrincipal,
	plugin,
	Server,
	str,
} from "@earendil-works/pi-roam/v1";
import type { DriverPort as Port } from "./driver-contract.ts";
import { output } from "./output-pins.ts";
import { music } from "./plugin.ts";

const audio = plugin("anulman.audio");
export const AudioSource = music.remote("audio-source", {
	version: 3,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { allowed: bool(), absent: bool(), guard: str() },
	methods: { verify: method(obj({ guard: str({ max: 36 }) }), bool()) },
});

export const AudioClients = audio.registry<object, unknown>("clients", { version: 2 });
export const Inbox = audio.registry<Port | undefined, object | undefined>(
	"client-inbox-git-pi-roam-music-ore2i5pzsdzxv",
	{ version: 1 },
);

export function serveInbox(host: FacetHost<PiRoamPrincipal>) {
	const ports = new WeakMap<object, Port>();
	host.serve(Inbox, {
		compose(entries) {
			const routes = entries.filter(({ plugin }) => plugin === output.id);
			const route = routes[0];
			if (routes.length !== 1 || route?.type !== "anulman.audio.routes" || route.version !== 1 || !route.value)
				return;
			const token = Object.freeze({});
			ports.set(token, route.value);
			return token;
		},
	});
	return (token: object | undefined) => token && ports.get(token);
}
