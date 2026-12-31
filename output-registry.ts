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
import { isAudio } from "./output-pins.ts";
import { music } from "./plugin.ts";

const audio = plugin("anulman.audio");
export const AudioSource = music.remote("audio-source", {
	version: 5,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { allowed: bool(), repository: str({ max: 128 }), guard: str() },
	methods: { verify: method(obj({ guard: str({ max: 36 }) }), bool()) },
});

export const AudioClients = audio.registry<object, unknown>("clients", { version: 2 });
export const Inbox = audio.registry<Port | undefined, object | undefined>(
	"client-inbox-git-pi-roam-music-ore2i5pzsdzxv",
	{ version: 1 },
);

export const NpmInbox = audio.registry<Port | undefined, object | undefined>(
	"client-inbox-npm-pi-roam-music-k4x25bzmidzeh",
	{ version: 1 },
);
export function serveInbox(host: FacetHost<PiRoamPrincipal>) {
	const ports = new WeakMap<object, { id: string; port: Port }>();
	for (const inbox of [Inbox, NpmInbox])
		host.serve(inbox, {
			compose(entries) {
				const routes = entries.filter(({ plugin }) => isAudio(plugin));
				const route = routes[0];
				if (
					entries.length !== 1 ||
					routes.length !== 1 ||
					route?.type !== "anulman.audio.routes" ||
					route.version !== 1 ||
					!route.value
				)
					return;
				const token = Object.freeze({});
				ports.set(token, { id: route.plugin, port: route.value });
				return token;
			},
		});
	return (token: object | undefined, id: string) => {
		const route = token && ports.get(token);
		return route?.id === id ? route.port : undefined;
	};
}
