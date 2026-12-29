import { nul, obj, str, union } from "@earendil-works/pi-roam/v1";
import { plugin, slotOf, useAction, useHeld, useHost } from "@earendil-works/pi-roam/v1/web";
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import type { Receipt } from "./consent.ts";
import { MusicPermissions } from "./contract.ts";

const token = str({ min: 36, max: 36 });
const part = str({ min: 1, max: 256 });
const receipt = plugin("anulman.music").pageSlot<Receipt | null>("music-access", {
	initial: null,
	stored: {
		version: 1,
		schema: union([
			nul(),
			obj({ id: token, browser: token, library: token, session: part, conversation: part, person: part }),
		]),
	},
});
export function useSavedAccess(person: string) {
	const host = useHost();
	const local = useMemo(() => slotOf(host, receipt, person), [person, host]);
	const saved = useSyncExternalStore(local.subscribe, local.read);
	const ready = useSyncExternalStore(local.subscribe, local.ready);
	const hold = useHeld(MusicPermissions, {}, []);
	const remote = hold.kind === "ready" ? hold.held.plain : undefined;
	const { run } = useAction(remote);
	const [error, setError] = useState("");
	const forget = useCallback(
		async (id: string) => {
			if (local.read()?.id === id) local.remove();
			setError("");
			if (remote) {
				const result = await run((ctx) => remote.forget({ id }, ctx));
				if (result.kind === "done" && result.value) return;
			}
			setError("Removed in this browser. Could not confirm revocation with Pi. Check the other tabs.");
		},
		[local, run, remote],
	);
	return { saved, ready, local, forget, error };
}
export function ForgetAccess({ person }: { person: string }) {
	const { saved, forget, error } = useSavedAccess(person);
	if (!saved && !error) return null;
	return (
		<section>
			{saved && (
				<>
					<small>Agent playback and music details remembered for one conversation in this browser.</small>
					<button type="button" onClick={() => void forget(saved.id)}>
						Revoke remembered music access
					</button>
				</>
			)}
			{error && <output>{error}</output>}
		</section>
	);
}
