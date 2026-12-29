export const diagnosticCodes = Object.freeze([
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
let active: { sink: Sink; signal: AbortSignal } | undefined;
export function bindDiagnosticSink(sink: Sink, signal: AbortSignal) {
	if (active || signal.aborted) return false;
	const subscription = { sink, signal };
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
