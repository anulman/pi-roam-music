import {
	contribute,
	type FacetHost,
	type FacetSelf,
	type PiRoamPrincipal,
	plugin,
	str,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { approvedAudio } from "../audio-source.ts";
import { output } from "../output-pins.ts";
import { music } from "../plugin.ts";
import type { SessionPort, Sessions } from "./transport.ts";

const audio = plugin("anulman.audio");
const Queues = audio.registry<object, SessionPort>("queues", { version: 1 });
export const Route = music.local("session-output", { version: 1, params: {}, members: { active: str() } });
export function connect(host: FacetHost<PiRoamPrincipal>, self: FacetSelf, clear: () => void) {
	const key = Object.freeze({ audio: output.commit });
	self.contribute(Queues, key);
	let sessions: Sessions | undefined;
	host.serve(Route, (_, live) => {
		const runtime = live.registry(ServerRuntime);
		const sources = live.follow((observer, ctx) => runtime.value.plugins.sources.listed(observer, ctx));
		const queues = live.registry(Queues);
		const active = live.writable("");
		function refresh() {
			const next = approvedAudio(sources.value) ? queues.value.sessions(key) : undefined;
			if (sessions === next) return;
			clear();
			sessions = next;
			active.set(sessions ? crypto.randomUUID() : "");
		}
		live.on(queues, refresh);
		live.on(sources, refresh);
		live.open(
			async () => {},
			() => {
				sessions = undefined;
				clear();
			},
		);
		return { active: live.derive([active], ([a]) => a) };
	});
	contribute(host, music.id("session-output-watch"), (live) => {
		live.get(Route, {});
	});
	return () => sessions;
}
