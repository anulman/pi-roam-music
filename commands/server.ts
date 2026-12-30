import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	allow,
	CallerKey,
	constant,
	contribute,
	defineFacet,
	deny,
	forbidden,
	PI_WORKSPACE,
	SessionId,
	str,
} from "@earendil-works/pi-roam/v1";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import { callerKey, RolePersons, ServerRuntime, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { approvedAudio } from "../audio-source.ts";
import { declare } from "../debug-server.ts";
import { allowAudio } from "../http.ts";
import { output } from "../output-pins.ts";
import { AudioSource } from "../output-registry.ts";
import { music, remembered } from "../plugin.ts";
import { Grant, requestLimit, trackLimit } from "./access.ts";
import { libraryId } from "./consent.ts";
import { DuckRequest, MusicPermissions, MusicReceiver, MusicSender, type Saved, SharedRequest } from "./contract.ts";
import { settingRequest } from "./duck-request.ts";
import { channels, personal } from "./queue.ts";

const ChatGuard = music.local("chat-guard", {
	version: 1,
	params: { session: SessionId, caller: CallerKey },
	members: { identity: str() },
});
const holdMs = 30000;
const key = (session: string, conversation: string) => JSON.stringify([session, conversation]);
const digest = (...values: string[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");

class Ledger {
	readonly db: DatabaseSync;
	readonly active = new Map<string, () => void>();
	constructor(dataDir: string) {
		this.db = new DatabaseSync(join(dataDir, "server", "anulman.music-grants.sqlite"));
		this.db.exec(`CREATE TABLE IF NOT EXISTS grants(
   id TEXT PRIMARY KEY, owner TEXT NOT NULL, session TEXT NOT NULL, scope TEXT NOT NULL,
   requests INTEGER NOT NULL, tracks INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0
  ) STRICT`);
	}
	reconcile(people: readonly string[]) {
		const owner = people.length === 1 ? digest(people[0]) : "";
		const rows = this.db.prepare("UPDATE grants SET revoked=1 WHERE owner<>? AND revoked=0 RETURNING id").all(owner);
		for (const row of rows) this.active.get(String(row.id))?.();
	}
	libraryChanged(person: string) {
		const rows = this.db
			.prepare("UPDATE grants SET revoked=1 WHERE owner=? AND revoked=0 RETURNING id")
			.all(digest(person));
		for (const row of rows) this.active.get(String(row.id))?.();
	}
	removed(session: string) {
		const rows = this.db
			.prepare("UPDATE grants SET revoked=1 WHERE session=? AND revoked=0 RETURNING id")
			.all(digest(session));
		for (const row of rows) this.active.get(String(row.id))?.();
	}
	forget(person: string, id: string) {
		const hash = digest(id);
		const changed = this.db
			.prepare(`INSERT INTO grants(id,owner,session,scope,requests,tracks,revoked) VALUES(?,?,'','',0,0,1)
 ON CONFLICT(id) DO UPDATE SET revoked=1 WHERE grants.owner=excluded.owner`)
			.run(hash, digest(person));
		if (changed.changes) this.active.get(hash)?.();
		return !!changed.changes;
	}
	open(saved: Saved, person: string, session: string, destination: string, create: boolean) {
		const id = digest(saved.id);
		const owner = digest(person);
		const scope = digest(person, destination, saved.browser, saved.library);
		if (
			create &&
			!this.db
				.prepare("INSERT OR IGNORE INTO grants(id,owner,session,scope,requests,tracks) VALUES(?,?,?,?,?,?)")
				.run(id, owner, digest(session), scope, requestLimit, trackLimit).changes
		)
			return;
		const row = this.db
			.prepare("SELECT requests,tracks FROM grants WHERE id=? AND scope=? AND revoked=0")
			.get(id, scope);
		if (!row) return;
		const spend = this.db.prepare(`UPDATE grants SET requests=requests-?, tracks=tracks-?
    WHERE id=? AND scope=? AND revoked=0 AND requests>=? AND tracks>=?`);
		return new Grant(
			Number(row.requests),
			Number(row.tracks),
			(requests, tracks) => spend.run(requests, tracks, id, scope, requests, tracks).changes === 1,
		);
	}
}

export default defineFacet((host, self) => {
	declare(host, self);
	self.contribute(Preferences, [remembered]);
	allowAudio(host);
	host.serve(
		AudioSource,
		(_params, who, _access, live) => {
			if (who.kind !== "person") throw forbidden("Personal player only");
			const runtime = live.registry(ServerRuntime);
			const sources = live.follow((observer, ctx) => runtime.value.plugins.sources.listed(observer, ctx));
			const preference = live.get(MyPreferences, { key: remembered.name }).current;
			const guard = live.writable(crypto.randomUUID());
			let previous: string | undefined;
			live.on(preference, ({ value }) => {
				const next = readPreferenceValue(remembered, value);
				if (previous !== undefined && previous !== next) {
					guard.set(crypto.randomUUID());
					ledger?.libraryChanged(who.person);
				}
				previous = next;
			});
			return {
				guard: live.derive([guard], ([value]) => value),
				verify: async ({ guard: previous }) => previous === guard.value && approvedAudio(sources.value),
				allowed: live.derive([sources], ([list]) => approvedAudio(list)),
				absent: live.derive(
					[sources],
					([list]) => list.kind === "ready" && !list.sources.some((s) => s.repository === output.id),
				),
			};
		},
		{
			linger: holdMs,
			admit: (_params, who) => constant(who.kind === "person" ? allow({}) : deny("Personal player only")),
		},
	);
	const players = channels();
	let ledger: Ledger | undefined;
	self.contribute(SessionRemoved, async (session) => {
		if (!ledger) throw new Error("Music permissions temporarily unavailable");
		ledger.removed(session);
	});
	contribute(host, music.id("permissions-watch"), (watch) => {
		const runtime = watch.registry(ServerRuntime);
		const people = watch.get(RolePersons, { workspace: PI_WORKSPACE }).persons;
		const db = watch.open(
			async () => {
				const store = new Ledger(runtime.value.dataDir);
				store.reconcile(people.value);
				ledger = store;
				return store;
			},
			(store) => {
				if (ledger === store) ledger = undefined;
				store.db.close();
			},
		);
		watch.on(people, ({ value }) => db.value.reconcile(value));
	});
	for (const [contract, setting] of [
		[DuckRequest, "duck"],
		[SharedRequest, "shared-output"],
	] as const)
		host.serve(
			contract,
			(_params, who, _access, self) => {
				if (who.kind !== "person") throw forbidden("Personal settings only");
				const preference = self.get(MyPreferences, { key: remembered.name }).current;
				const people = self.get(RolePersons, { workspace: PI_WORKSPACE }).persons;
				const runtime = self.registry(ServerRuntime);
				function request(library: string) {
					if (
						who.kind !== "person" ||
						!personal(people.value, who.person) ||
						libraryId(readPreferenceValue(remembered, preference.value)) !== library
					)
						return;
					return settingRequest(runtime.value.dataDir, who.person, setting);
				}
				return {
					pending: async ({ library }) => request(library)?.id ?? null,
					confirm: async ({ library, id, saved, enabled }) => {
						const pending = request(library);
						if (!pending || pending.id !== id) return false;
						try {
							pending.confirm(saved, enabled);
							return true;
						} catch {
							return false;
						}
					},
				};
			},
			{ admit: (_params, who) => constant(who.kind === "person" ? allow({}) : deny("Personal settings only")) },
		);
	host.serve(
		MusicPermissions,
		(_params, principal) => {
			if (principal.kind !== "person") throw forbidden("Personal settings only");
			return { forget: async ({ id }) => ledger?.forget(principal.person, id) ?? false };
		},
		{ admit: (_params, who) => constant(who.kind === "person" ? allow({}) : deny("Personal settings only")) },
	);
	host.serve(
		ChatGuard,
		({ session, caller }, self) => {
			const access = self.get(SessionAccess, { session, callerKey: caller }).answer;
			const guard = self.writable(crypto.randomUUID());
			let last: string | undefined;
			self.on(access, ({ value }) => {
				const next = value?.ticks.includes("send") ? value.agentThing : "";
				if (last !== undefined && last !== next) guard.set(crypto.randomUUID());
				last = next;
			});
			return { identity: self.derive([guard], ([value]) => value) };
		},
		{ linger: holdMs },
	);
	host.serve(
		MusicReceiver,
		({ session, conversation }, principal, _access, self) => {
			if (principal.kind !== "person") throw forbidden("Personal player only");
			const person = principal.person;
			const destination = key(session, conversation);
			const chat = self.get(ChatGuard, { session, caller: callerKey(principal) });
			const persons = self.get(RolePersons, { workspace: PI_WORKSPACE }).persons;
			const preference = self.get(MyPreferences, { key: remembered.name }).current;
			const matches = (library: string) => libraryId(readPreferenceValue(remembered, preference.value)) === library;
			const pending = self.writable("");
			const revoked = self.writable(false);
			let receiver: ReturnType<typeof players.connect>;
			let saved: Saved | undefined;
			function close() {
				receiver?.close();
				receiver = undefined;
				if (saved && ledger?.active.get(digest(saved.id)) === revoke) ledger.active.delete(digest(saved.id));
			}
			function revoke() {
				close();
				revoked.set(true);
			}
			const allowed = () =>
				!revoked.value && personal(persons.value, person) && (!saved || (!!ledger && matches(saved.library)));
			function attach(record?: Saved, create = false) {
				if (receiver || !allowed() || players.has(destination)) return false;
				if (record && !matches(record.library)) return false;
				const grant = record ? ledger?.open(record, person, session, destination, create) : new Grant();
				if (!grant) return false;
				saved = record;
				receiver = players.connect(destination, allowed, (id) => pending.set(id), grant);
				if (receiver && saved) ledger?.active.set(digest(saved.id), revoke);
				return !!receiver;
			}
			self.open(async () => {}, close);
			self.on(preference, () => {
				if (saved && !matches(saved.library)) ledger?.forget(person, saved.id);
			});
			return {
				guard: self.derive([chat.identity], ([value]) => value),
				pending: self.derive([pending], ([id]) => id),
				revoked: self.derive([revoked], ([flag]) => flag),
				enable: async () => attach(),
				remember: async (record) => attach(record, true),
				restore: async (record) => attach(record),
				reply: async ({ id, value }) => receiver?.reply(id, value) ?? false,
				take: async ({ id }) => receiver?.take(id) ?? null,
			};
		},
		{
			admit: ({ session }, who, self) => {
				if (who.kind !== "person") return constant(deny("Personal player only"));
				const access = self.get(SessionAccess, { session, callerKey: callerKey(who) }).answer;
				return self.derive(
					[self.get(RolePersons, { workspace: PI_WORKSPACE }).persons, access],
					([people, answer]) =>
						personal(people, who.person) && answer?.ticks.includes("send")
							? allow({})
							: deny("Personal session only"),
				);
			},
		},
	);
	host.serve(
		MusicSender,
		({ conversation }, _principal, { session }) => ({
			request: (command, ctx) => players.request(key(session, conversation), command, ctx.abortSignal),
			dispatch: (command, ctx) => players.dispatch(key(session, conversation), command, ctx.abortSignal),
		}),
		{
			admit: (_params, who) =>
				constant(who.kind === "worker" ? allow({ session: who.session }) : deny("Session workers only")),
		},
	);
});
