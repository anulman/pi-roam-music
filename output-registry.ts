import { bool, type FacetHost, obj, type PiRoamPrincipal, plugin, Server } from "@earendil-works/pi-roam/v1";
import { music } from "./plugin.ts";
import type { AudioClient } from "./shared.ts";

const audio = plugin("anulman.audio");
export const audioRepository = "git-pi-roam-audio-wjc2uisaqpisp";
export const AudioSource = music.remote("audio-source", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { allowed: bool() },
	methods: {},
});

type Port = {
	client(key: object, receiver: AudioClient, permission: AbortSignal): AbortSignal | undefined;
};
export const AudioClients = audio.registry<object, unknown>("clients", { version: 2 });
export const Inbox = audio.registry<Port | undefined, object | undefined>(
	"client-inbox-git-pi-roam-music-ore2i5pzsdzxv",
	{ version: 1 },
);

export function serveInbox(host: FacetHost<PiRoamPrincipal>) {
	const ports = new WeakMap<object, Port>();
	host.serve(Inbox, {
		compose(entries) {
			const routes = entries.filter(({ plugin }) => plugin === audioRepository);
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
