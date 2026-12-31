import type { ReadPurpose } from "./driver-contract.ts";
export const diagnosticCodes = Object.freeze([
	"music.range.idle-headers",
	"music.range.idle-body",
	"music.range.retry",
	"music.range.current-request",
	"music.range.current-response",
	"music.range.current-body",
	"music.range.current-validated",
	"music.range.current-abort",
	"music.range.current-failed",
	"music.range.prefetch-request",
	"music.range.prefetch-response",
	"music.range.prefetch-body",
	"music.range.prefetch-validated",
	"music.range.prefetch-abort",
	"music.range.prefetch-failed",
	"music.range.warm-request",
	"music.range.warm-response",
	"music.range.warm-body",
	"music.range.warm-validated",
	"music.range.warm-abort",
	"music.range.warm-failed",
	"music.more.validated",

	"music.access.reply.accepted",
	"music.access.reply.rejected",
	"music.access.revoke",
	"music.access.take.append",
	"music.access.take.clear",
	"music.access.take.insertNext",
	"music.access.take.inspect",
	"music.access.take.move",
	"music.access.take.next",
	"music.access.take.pause",
	"music.access.take.play",
	"music.access.take.previous",
	"music.access.take.remove",
	"music.access.take.replace",
	"music.access.take.resume",
	"music.access.take.search",
	"music.access.take.start",
	"music.access.take.talk",
] as const);
type Code = (typeof diagnosticCodes)[number];
const known = new Set<string>(diagnosticCodes);
export function isDiagnosticCode(value: unknown): value is Code {
	return typeof value === "string" && known.has(value);
}
type Sink = (code: Code) => void;
let active: { sink: Sink; signal: AbortSignal; seen: Map<Code, number> } | undefined;
export function bindDiagnosticSink(sink: Sink, signal: AbortSignal) {
	if (active || signal.aborted) return false;
	const subscription = { sink, signal, seen: new Map<Code, number>() };
	signal.addEventListener(
		"abort",
		() => {
			if (active === subscription) active = undefined;
		},
		{ once: true },
	);
	active = subscription;
	return true;
}
function deliver(subscription: typeof active, code: Code) {
	if (!subscription || active !== subscription || subscription.signal.aborted || !isDiagnosticCode(code)) return;
	try {
		subscription.sink(code);
	} catch {}
}
export function diag(code: Code) {
	deliver(active, code);
}

export function rangeTrace(purpose?: ReadPurpose) {
	const capture = active;
	if (!capture || !(purpose === "warm" || purpose === "prefetch" || purpose === "current")) return;
	return (
		stage:
			| "request"
			| "response"
			| "body"
			| "validated"
			| "abort"
			| "failed"
			| "idle-headers"
			| "idle-body"
			| "retry",
	) => {
		if (capture !== active || capture.signal.aborted) return;
		const code: Code =
			stage === "idle-headers" || stage === "idle-body" || stage === "retry"
				? `music.range.${stage}`
				: `music.range.${purpose}-${stage}`;
		const repeat = stage === "validated" && purpose !== "warm" ? "music.more.validated" : undefined;

		const now = performance.now();
		const last = capture.seen.get(code);
		if (last === undefined || now - last >= 180_000) {
			capture.seen.set(code, now);
			deliver(capture, code);
		} else if (repeat && now - (capture.seen.get(repeat) ?? -Infinity) >= 30_000) {
			capture.seen.set(repeat, now);
			deliver(capture, repeat);
		}
	};
}
