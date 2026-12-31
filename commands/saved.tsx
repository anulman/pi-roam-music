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
function useReceipt(person: string) {
	const host = useHost();
	const local = useMemo(() => slotOf(host, receipt, person), [person, host]);
	const saved = useSyncExternalStore(local.subscribe, local.read);
	return { saved, local };
}
export function useHasSavedAccess(person: string) {
	return useReceipt(person).saved?.person === person;
}
export function useSavedAccess(person: string) {
	const { saved, local } = useReceipt(person);
	const ready = useSyncExternalStore(local.subscribe, local.ready);
	const hold = useHeld(MusicPermissions, {}, []);
	const remote = hold.kind === "ready" ? hold.held.plain : undefined;
	const { run, pending } = useAction(remote);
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
	return { saved, ready, local, forget, error, pending };
}
export function ForgetAccess({ person }: { person: string }) {
	const { saved, forget, error, pending } = useSavedAccess(person);
	if (pending) return <output>Revoking…</output>;
	if (!saved && !error) return null;
	return (
		<section>
			{saved && (
				<>
					<small>
						Playback control, queue editing and library search remembered for one chat in this browser.
					</small>
					<button
						type="button"
						onClick={(event) => {
							if (event.nativeEvent.isTrusted && document.visibilityState === "visible") void forget(saved.id);
						}}
					>
						Revoke remembered library access
					</button>
				</>
			)}
			{error && <output>{error}</output>}
		</section>
	);
}
