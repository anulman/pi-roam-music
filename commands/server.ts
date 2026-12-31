import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	type AdmitSelf,
	allow,
	CallerKey,
	constant,
	contribute,
	defineFacet,
	deny,
	forbidden,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	SessionId,
	str,
} from "@earendil-works/pi-roam/v1";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import { callerKey, RolePersons, ServerRuntime, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { approvedAudio, audioSource } from "../audio-source.ts";
import { declare } from "../debug-server.ts";
import { allowProviders } from "../http.ts";
import { serveLibraries } from "../library-server.ts";
import { serveOrigin } from "../origin-server.ts";
import { AudioSource } from "../output-registry.ts";
import { music, remembered } from "../plugin.ts";
import { Grant } from "./access.ts";
import { libraryId } from "./consent.ts";
import { AccessOffer, AccessSender, MusicPermissions, MusicReceiver, MusicSender, type Saved } from "./contract.ts";
import { serveJukebox } from "./jukebox-server.ts";
import { offers } from "./offers.ts";
import { channels, personal } from "./queue.ts";
import { SessionStore } from "./session-store.ts";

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
	readonly sessions: SessionStore;

	readonly active = new Map<string, () => void>();
	constructor(dataDir: string) {
		this.db = new DatabaseSync(join(dataDir, "server", "anulman.music-grants.sqlite"));
		this.sessions = new SessionStore(this.db, digest);
		this.db.exec("CREATE TABLE IF NOT EXISTS restrict_viewers(session TEXT PRIMARY KEY) STRICT");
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
	viewers(session: string, allow?: boolean) {
		const id = digest(session);
		if (allow === false) this.db.prepare("INSERT OR IGNORE INTO restrict_viewers VALUES(?)").run(id);
		if (allow === true) this.db.prepare("DELETE FROM restrict_viewers WHERE session=?").run(id);
		return !this.db.prepare("SELECT 1 FROM restrict_viewers WHERE session=?").get(id);
	}
	removed(session: string) {
		const rows = this.db
			.prepare("UPDATE grants SET revoked=1 WHERE session=? AND revoked=0 RETURNING id")
			.all(digest(session));
		for (const row of rows) this.active.get(String(row.id))?.();
		this.sessions.clear(session);
		this.viewers(session, true);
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
				.prepare("INSERT OR IGNORE INTO grants(id,owner,session,scope,requests,tracks) VALUES(?,?,?,?,0,0)")
				.run(id, owner, digest(session), scope).changes
		)
			return;
		const current = this.db.prepare("SELECT 1 FROM grants WHERE id=? AND scope=? AND revoked=0");
		return () => !!current.get(id, scope);
	}
}

export default defineFacet((host, self) => {
	declare(host, self);
	self.contribute(Preferences, [remembered]);
	allowProviders(host);
	serveLibraries(host, self);
	host.serve(
		AudioSource,
		(_params, who, _access, live) => {
			if (who.kind !== "person") throw forbidden("Personal player only");
			const runtime = live.registry(ServerRuntime);
			const sources = live.follow((observer, ctx) => runtime.value.plugins.sources.listed(observer, ctx));
			const preference = live.get(MyPreferences, { key: remembered.name }).current;
			const guard = live.writable(crypto.randomUUID());
			const identity = live.derive([sources], ([list]) => {
				const row = audioSource(list);
				return row ? JSON.stringify([row.repository, row.running, row.revision, row.layer, row.generation]) : "";
			});
			live.on(identity, () => guard.set(crypto.randomUUID()));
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
				repository: live.derive([sources], ([list]) => audioSource(list)?.repository ?? ""),
				allowed: live.derive([sources], ([list]) => approvedAudio(list)),
			};
		},
		{
			linger: holdMs,
			admit: (_params, who) => constant(who.kind === "person" ? allow({}) : deny("Personal player only")),
		},
	);
	const players = channels();
	const grants = new Map<
		string,
		{ tab: string; incarnation: string; signIn: string | undefined; person: string; allowed: () => boolean }
	>();
	serveOrigin(host, (session, conversation, person, signIn, incarnation, tab) => {
		const grant = grants.get(key(session, conversation));
		return (
			grant?.tab === tab &&
			grant.person === person &&
			grant.signIn === signIn &&
			grant.incarnation === incarnation &&
			grant.allowed()
		);
	});
	let ledger: Ledger | undefined;
	const jukebox = serveJukebox(host, self, () => {
		if (!ledger) throw new Error("Jukebox policy unavailable");
		return ledger;
	});
	self.contribute(SessionRemoved, async (session) => {
		if (!ledger) throw new Error("Music permissions temporarily unavailable");
		jukebox.retire(session);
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
				if (ledger === store) {
					jukebox.close();
					ledger = undefined;
				}
				store.db.close();
			},
		);
		watch.on(people, ({ value }) => db.value.reconcile(value));
	});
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
	const personalChat = ({ session }: { session: SessionId }, who: PiRoamPrincipal, self: AdmitSelf) => {
		if (who.kind !== "person") return constant(deny("Personal player only"));
		const access = self.get(SessionAccess, { session, callerKey: callerKey(who) }).answer;
		return self.derive([self.get(RolePersons, { workspace: PI_WORKSPACE }).persons, access], ([people, answer]) =>
			personal(people, who.person) && answer?.ticks.includes("send") ? allow({}) : deny("Personal session only"),
		);
	};
	const prompts = offers();
	host.serve(
		AccessSender,
		({ conversation }, _principal, { session }) => ({
			offer: async ({ author }) => prompts.offer(key(session, conversation), author),
		}),
		{
			admit: (_params, who) =>
				constant(who.kind === "worker" ? allow({ session: who.session }) : deny("Session workers only")),
		},
	);
	host.serve(
		AccessOffer,
		({ session, conversation }, who, _access, self) => {
			if (who.kind !== "person") throw forbidden("Personal player only");
			const chat = self.get(ChatGuard, { session, caller: callerKey(who) });
			let guard: string | undefined;
			const card = self.writable("");
			const page = prompts.connect(key(session, conversation), who.person, (id) => {
				guard = chat.identity.value;
				card.set(id);
			});
			self.open(async () => {}, page.close);
			return {
				card: self.derive([card, chat.identity], ([id, current]) => (current === guard ? id : "")),
				claim: async ({ id }) => chat.identity.value === guard && page.claim(id),
			};
		},
		{ admit: personalChat },
	);
	host.serve(
		MusicReceiver,
		({ session, conversation, tab }, principal, _access, self) => {
			if (principal.kind !== "person") throw forbidden("Personal player only");
			const { person, signIn } = principal;
			const destination = key(session, conversation);
			const chat = self.get(ChatGuard, { session, caller: callerKey(principal) });
			const persons = self.get(RolePersons, { workspace: PI_WORKSPACE }).persons;
			const preference = self.get(MyPreferences, { key: remembered.name }).current;
			const matches = (library: string) => libraryId(readPreferenceValue(remembered, preference.value)) === library;
			const pending = self.writable("");
			const revoked = self.writable(false);
			let receiver: ReturnType<typeof players.connect>;
			let saved: Saved | undefined;
			let current: (() => boolean) | undefined;
			function close() {
				if (receiver) grants.delete(destination);
				receiver?.close();
				receiver = undefined;
				if (saved && ledger?.active.get(digest(saved.id)) === revoke) ledger.active.delete(digest(saved.id));
			}
			function revoke() {
				close();
				revoked.set(true);
			}
			const allowed = () =>
				!revoked.value &&
				personal(persons.value, person) &&
				(!saved || (!!ledger && matches(saved.library) && !!current?.()));
			function attach(incarnation: string, record?: Saved, create = false) {
				if (receiver || !allowed() || players.has(destination)) return false;
				if (record && !matches(record.library)) return false;
				current = record && ledger?.open(record, person, session, destination, create);
				if (record && !current?.()) return false;
				saved = record;
				receiver = players.connect(destination, allowed, (id) => pending.set(id), new Grant());
				if (receiver) grants.set(destination, { person, tab, incarnation, signIn, allowed });
				if (receiver && saved) ledger?.active.set(digest(saved.id), revoke);
				return !!receiver;
			}
			self.open(async ({ abortSignal }) => {
				abortSignal?.addEventListener("abort", close, { once: true });
			}, close);
			self.on(preference, () => {
				if (saved && !matches(saved.library)) ledger?.forget(person, saved.id);
			});
			return {
				guard: self.derive([chat.identity], ([value]) => value),
				pending: self.derive([pending], ([id]) => id),
				revoked: self.derive([revoked], ([flag]) => flag),
				enable: async (_, ctx) => attach(ctx.incarnation),
				remember: async (record, ctx) => attach(ctx.incarnation, record, true),
				restore: async (record, ctx) => attach(ctx.incarnation, record),
				reply: async ({ id, value }) => receiver?.reply(id, value) ?? false,
				take: async ({ id }) => receiver?.take(id) ?? null,
				receive: async ({ id }) => receiver?.receive(id) ?? null,
				deliver: async ({ id }) => receiver?.deliver(id) ?? null,
			};
		},
		{ admit: personalChat, accepts: { 3: {}, 4: {} } },
	);
	host.serve(
		MusicSender,
		({ conversation }, _principal, { session }) => {
			const destination = key(session, conversation);
			const requested = (by?: string) => by !== undefined && grants.get(destination)?.person === by;
			return {
				request: (command, ctx) => players.request(destination, command, ctx.abortSignal),
				select: ({ query }, ctx) => players.select(destination, query, ctx.abortSignal),
				play: ({ query, by }, ctx) => players.select(destination, query, ctx.abortSignal, requested(by)),
				start: ({ command, by }, ctx) => players.request(destination, command, ctx.abortSignal, requested(by)),
				replaceAndStart: ({ ids, revision, by }, ctx) =>
					players.request(destination, { cmd: "replace", ids, revision }, ctx.abortSignal, requested(by), true),
			};
		},
		{
			accepts: { 1: {}, 2: {} },
			admit: (_params, who) =>
				constant(who.kind === "worker" ? allow({ session: who.session }) : deny("Session workers only")),
		},
	);
});
