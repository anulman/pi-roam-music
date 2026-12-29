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
	"music.controls.backward",
	"music.controls.claim.child",
	"music.controls.claim.top",
	"music.controls.forward",
	"music.controls.next",
	"music.controls.pause",
	"music.controls.play",
	"music.controls.previous",
	"music.controls.release",
	"music.controls.seek",
	"music.controls.stale",
	"music.controls.stop",
	"music.player.denied.browser",
	"music.player.loss",
	"music.player.native",
	"music.player.native.resolved",
	"music.player.phase.error",
	"music.player.phase.idle",
	"music.player.phase.loading",
	"music.player.phase.paused",
	"music.player.phase.playing",
	"music.player.phase.talking",
	"music.player.unprepared.aborted",
	"music.player.unprepared.absent",
	"music.player.unprepared.stale",
	"music.prepare.abort.denied",
	"music.prepare.abort.failed",
	"music.prepare.abort.route",
	"music.prepare.abort.timeout",
	"music.prepare.bind",
	"music.prepare.child",
	"music.prepare.frame-miss",
	"music.prepare.prime",
	"music.prepare.stale",
	"music.prepare.stale.epoch",
	"music.prepare.stale.hidden",
	"music.prepare.start",
	"music.prepare.wait-context",
	"music.prepare.wait-empty",
	"music.prepare.wait-primer",
	"music.stream.control",
	"music.stream.deny",
	"music.stream.fail",
	"music.stream.mount",
	"music.stream.open",
	"music.stream.registered",
	"music.stream.release",
	"music.stream.seek",
	"music.stream.serve",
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
export function captureDiagnostics(): Sink {
	const subscription = active;
	return (code) => deliver(subscription, code);
}
