import type { Driver, Item } from "./driver-contract.ts";

import { waveMime } from "./relay.ts";
export class UnsupportedWave extends Error {}
export function switchRoute(driver: Driver) {
	return driver.preparedRoute ? driver.preparedRoute() : driver.snapshot().route;
}

export async function prepareSwitch(item: Item, driver: Driver, signal: AbortSignal) {
	const route = switchRoute(driver);
	if (item.resolve) {
		if (!driver.acceptsFlac) return;
		const resolved = await item.resolve(signal, route, driver.acceptsFlac);
		signal.throwIfAborted();
		item.resolve = async (stop, current) => {
			stop.throwIfAborted();
			if (!item.available?.() || current !== route) throw Error("Playback route changed");
			return resolved;
		};
		return;
	}
	if (route && (route === "blob") !== !!item.blob) throw Error("Incompatible playback route");
	if (!item.blob) {
		if (item.mime === waveMime) {
			if (
				item.size < 44 ||
				!driver.acceptsWave ||
				!driver.acceptsWave(await item.read(0, 44, signal, "warm"), item.size)
			)
				throw new UnsupportedWave();
			return;
		}
		const bytes = await item.read(0, Math.min(item.size, 42), signal, "warm");
		if (driver.acceptsFlac && !driver.acceptsFlac(bytes)) throw Error("Unsupported stream");
		return;
	}
	const length = item.size || (await item.length?.(signal));
	if (!length) throw Error("Empty recording");
	const header = await item.read(0, Math.min(64, length), signal, "warm");
	if (item.mime === "audio/wav") {
		const tag = (i: number) => String.fromCharCode(...header.subarray(i, i + 4));
		const riff = tag(0);
		const wave64 = riff === "riff" && tag(24) === "wave";
		if (!wave64 && (!["RIFF", "RIFX", "RF64", "BW64"].includes(riff) || tag(8) !== "WAVE"))
			throw Error("Missing WAVE header");
	}
}
