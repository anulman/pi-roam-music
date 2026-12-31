export async function visibleTap(
	page: EventTarget,
	doc: EventTarget & { visibilityState: DocumentVisibilityState },
	claim: () => Promise<boolean>,
	apply: () => string,
) {
	if (doc.visibilityState !== "visible") return;
	const pending = new AbortController();
	const { signal } = pending;
	const canceled = new Promise<false>((resolve) => {
		signal.addEventListener("abort", () => resolve(false), { once: true });
	});
	const cancel = () => pending.abort();
	const start = performance.now();
	const timer = setTimeout(cancel, 4000);
	page.addEventListener("pagehide", cancel, { signal });
	doc.addEventListener("visibilitychange", cancel, { signal });
	try {
		if (
			(await Promise.race([claim(), canceled])) &&
			!signal.aborted &&
			doc.visibilityState === "visible" &&
			performance.now() - start <= 4000
		)
			return apply();
	} finally {
		clearTimeout(timer);
		pending.abort();
	}
}
