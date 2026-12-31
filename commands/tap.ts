export async function visibleTap(
	page: EventTarget,
	doc: EventTarget & { visibilityState: DocumentVisibilityState },
	claim: () => Promise<boolean>,
	apply: () => string,
) {
	if (doc.visibilityState !== "visible") return;
	const pending = new AbortController();
	const cancel = () => pending.abort();
	const { signal } = pending;
	const start = performance.now();
	page.addEventListener("pagehide", cancel, { signal });
	doc.addEventListener("visibilitychange", cancel, { signal });
	try {
		if ((await claim()) && !signal.aborted && doc.visibilityState === "visible" && performance.now() - start <= 4000)
			return apply();
	} finally {
		cancel();
	}
}
