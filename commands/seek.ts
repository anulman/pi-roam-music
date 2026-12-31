import type { Action } from "../origin.ts";

type Seek = Extract<Action, object>;

// The model can normalize spoken units, but a malformed clock must never become a partial seek.
export function parseSeek(seek?: Seek["seek"], time?: string): Seek | undefined {
	if (!seek || !time || time.length > 64) return;
	const text = time.trim().toLowerCase();
	const clock = /^(?:(\d+):([0-5]\d)|([0-9]+)):([0-5]\d)$/.exec(text);
	const units = /^(\d+|a(?= )|one(?= ))\s*(s|sec|seconds?|m|min|minutes?|h|hours?)( and a half)?$/.exec(text);
	let seconds: number;
	if (clock) seconds = Number(clock[1] ?? 0) * 3600 + Number(clock[2] ?? clock[3]) * 60 + Number(clock[4]);
	else if (units) {
		const quantity = units[1] === "a" || units[1] === "one" ? 1 : Number(units[1]);
		const scale = units[2].startsWith("h") ? 3600 : units[2].startsWith("m") ? 60 : 1;
		seconds = (quantity + (units[3] ? 0.5 : 0)) * scale;
	} else return;
	if (!Number.isSafeInteger(seconds) || (!seconds && seek !== "to")) return;
	return { seek, seconds };
}

export function destination({ seek, seconds }: Seek, position: number, duration: number) {
	if (
		!Number.isSafeInteger(seconds) ||
		seconds < 0 ||
		(!seconds && seek !== "to") ||
		!Number.isFinite(duration) ||
		!Number.isFinite(position) ||
		position < 0 ||
		position >= duration
	)
		return;
	let target: number;
	switch (seek) {
		case "to":
			target = seconds;
			break;
		case "forward":
			target = position + seconds;
			break;
		case "backward":
			target = Math.max(0, position - seconds);
			break;
		default:
			return;
	}
	// Reaching the exact end can fire ended and advance a queue.
	if (target < duration) return target;
}
