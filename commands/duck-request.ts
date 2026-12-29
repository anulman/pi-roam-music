import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Only the owner of the Pi data directory can issue a short-lived, person-specific request.
export function settingRequest(dir: string, person: string, setting: "duck" | "shared-output") {
	const path = join(dir, "server", `anulman.music-${setting}-on.json`);
	try {
		const { owner, id, until } = JSON.parse(readFileSync(path, "utf8"));
		if (
			owner !== createHash("sha256").update(person).digest("hex") ||
			typeof id !== "string" ||
			!/^[0-9a-f-]{36}$/.test(id) ||
			!Number.isSafeInteger(until) ||
			until < Date.now() ||
			until > Date.now() + 1800000
		)
			return;
		if (existsSync(`${path}.${id}.receipt`)) return;
		return {
			id,
			confirm(saved: boolean, enabled: boolean) {
				writeFileSync(`${path}.${id}.receipt`, JSON.stringify({ saved, enabled }), { flag: "wx", mode: 0o600 });
			},
		};
	} catch {
		return;
	}
}
