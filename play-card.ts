import type { ClientDevices, DeviceScope } from "./device-contract.ts";
import type { Player } from "./player.ts";

export function authorizePlayCard(player: Player, devices: ClientDevices, scope: DeviceScope, live: () => boolean) {
	const permit = new AbortController();
	const allowed = () => !permit.signal.aborted && live() && player.devices() === devices;
	devices.attachPlayer((target) => {
		if (scope.session !== target.session || scope.conversation !== target.conversation || !allowed()) return;
		const { queue, phase, generation, seekToken } = player;
		if (!queue.entries.length || phase === "playing" || phase === "loading") return;
		const revision = queue.revision;
		let used = false;
		return (event) => {
			if (used || !event.isTrusted || event.type !== "click" || document.visibilityState !== "visible" || !allowed())
				return false;
			if (
				player.generation !== generation ||
				player.queue !== queue ||
				queue.revision !== revision ||
				player.phase !== phase ||
				player.seekToken !== seekToken
			)
				return false;
			used = true;
			return player.control({ cmd: "play" }) === '{"accepted":true}';
		};
	}, permit.signal);
	return () => permit.abort();
}
