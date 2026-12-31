import type { ClientDevices, DeviceScope } from "./device-contract.ts";
import type { Player } from "./player.ts";

export function authorizePlayCard(player: Player, devices: ClientDevices, scope: DeviceScope, live: () => boolean) {
	const permit = new AbortController();
	const allowed = () => !permit.signal.aborted && live() && player.devices() === devices;
	const offer = (target: DeviceScope) => {
		if (scope.session !== target.session || scope.conversation !== target.conversation || !allowed()) return;
		const { queue, phase, generation, seekToken } = player;
		if (
			player.hasPlayback ||
			!queue.entries.length ||
			phase === "playing" ||
			phase === "loading" ||
			phase === "buffering"
		)
			return;
		const revision = queue.revision;
		let used = false;
		return (event: Event) => {
			if (used || !event.isTrusted || event.type !== "click" || document.visibilityState !== "visible" || !allowed())
				return false;
			if (
				player.hasPlayback ||
				player.generation !== generation ||
				player.queue !== queue ||
				queue.revision !== revision ||
				player.phase !== phase ||
				player.seekToken !== seekToken
			)
				return false;
			used = true;
			return "accepted" in player.control({ cmd: "play" });
		};
	};
	devices.attachPlayer(offer, permit.signal, scope);
	return () => permit.abort();
}
