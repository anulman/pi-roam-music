import { bool, nul, union } from "@earendil-works/pi-roam/v1";
import { plugin, slotOf, useAction, useHeld, useHost } from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { DuckRequest } from "./commands/contract.ts";

import type { Player } from "./player.ts";

const setting = plugin("anulman.music").pageSlot<boolean | null>("duck-speech", {
	initial: null,
	stored: { version: 1, schema: union([nul(), bool()]) },
});
export function useDucking(player: Player, person: string) {
	const host = useHost();
	const slot = useMemo(() => slotOf(host, setting, person), [host, person]);
	const ready = useSyncExternalStore(slot.subscribe, slot.ready);
	const choice = useSyncExternalStore(slot.subscribe, slot.read);
	useSyncExternalStore(player.subscribe, player.snapshot);
	const generation = player.generation;
	const supported =
		typeof AudioContext === "function" && typeof AudioContext.prototype.createMediaElementSource === "function";
	const compatible = player.speech.available && supported;
	const wanted = choice ?? compatible;
	const connected = !!player.library?.tracks.length;
	const idle = player.phase !== "playing" && player.phase !== "loading";
	useLayoutEffect(() => {
		if (!ready || !connected || !player.belongsTo(person) || player.generation !== generation) return;
		if (!wanted || (idle && compatible)) player.configureDucking(person, wanted);
	}, [player, person, wanted, ready, generation, idle, connected, compatible]);
	return {
		ready,
		wanted,
		change: (next: boolean) => {
			if (!ready || !player.belongsTo(person)) return;
			player.duckUnsaved = !slot.set(next);
			player.configureDucking(person, next);
		},
	};
}

export function useRequestedSettings(player: Player, person: string, library?: string) {
	const host = useHost();
	const slot = useMemo(() => slotOf(host, setting, person), [host, person]);
	const ready = useSyncExternalStore(slot.subscribe, slot.ready);
	const hold = useHeld(DuckRequest, library ? {} : undefined, []);
	const remote = hold.kind === "ready" ? hold.held.plain : undefined;
	const { overlap } = useAction(remote);
	const generation = player.generation;
	useLayoutEffect(() => {
		if (!library || !remote || !ready || slot.read() !== null) return;
		let live = true;
		void overlap((ctx) => remote.pending({ library }, ctx)).then((result) => {
			if (
				!live ||
				result.kind !== "done" ||
				!result.value ||
				slot.read() !== null ||
				!player.belongsTo(person) ||
				generation !== player.generation ||
				!player.library?.remembered
			)
				return;
			const id = result.value;
			const saved = slot.set(true);
			player.duckUnsaved = !saved;
			player.configureDucking(person, true);
			const enabled = player.speech.enabled;
			void overlap((ctx) => remote.confirm({ library, id, saved, enabled }, ctx));
		});
		return () => {
			live = false;
		};
	}, [library, person, player, remote, overlap, ready, slot, generation]);
}
const sharedSetting = plugin("anulman.music").pageSlot<boolean>("shared-output", {
	initial: true,
	stored: { version: 1, schema: bool() },
});
export function useSharedOutput(player: Player, person: string) {
	const host = useHost();
	const slot = useMemo(() => slotOf(host, sharedSetting, person), [host, person]);
	const loaded = useSyncExternalStore(slot.subscribe, slot.ready);
	useSyncExternalStore(player.subscribe, player.snapshot);
	const pairing = player.pairedWith(person);
	const opted = useSyncExternalStore(slot.subscribe, slot.read);
	const generation = player.generation;
	useLayoutEffect(() => {
		if (loaded && generation === player.generation)
			player.configureShared(person, !!pairing && !pairing.aborted && opted);
	}, [player, person, generation, loaded, opted, pairing]);
	return {
		loaded,
		compatible: !!pairing,
		opted,
		change: (next: boolean) => {
			if (!loaded || !player.belongsTo(person)) return;
			player.sharedUnsaved = !slot.set(next);
			player.configureShared(person, !!pairing && !pairing.aborted && next);
		},
	};
}
