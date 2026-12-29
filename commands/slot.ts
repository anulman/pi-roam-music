export function pairingSlot() {
	let selected: { id: string; revoke: () => void } | undefined;
	return {
		free() {
			return !selected;
		},
		acquire(id: string, revoke: () => void) {
			const old = selected;
			selected = { id, revoke };
			old?.revoke();
		},
		owns(id: string) {
			return selected?.id === id;
		},
		release(id: string) {
			if (selected?.id === id) selected = undefined;
		},
	};
}
