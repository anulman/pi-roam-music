import assert from "node:assert/strict";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	owner,
	person,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { remembered } from "../plugin.ts";
import { untrustedAudio } from "../test/untrusted-audio.mjs";
import { browserReply, Grant } from "./access.ts";
import { AccessOffer, AccessSender, LocalControls, MusicPermissions, MusicReceiver, MusicSender } from "./contract.ts";
import { Jukebox } from "./jukebox.ts";
import { channels } from "./queue.ts";
import { pairingSlot } from "./slot.ts";

const music = process.env.MUSIC_PLUGIN ?? process.cwd();
const plugins = [music, untrustedAudio];

test("another composer immediately takes exclusive control; stale cleanup cannot release it", () => {
	const slot = pairingSlot();
	let revoked = false;
	slot.acquire("one", () => {
		revoked = true;
	});
	slot.acquire("two", () => {});
	assert.ok(revoked);
	slot.release("one");
	assert.ok(slot.owns("two"));
	assert.ok(!slot.owns("one"));
	slot.release("two");
	assert.ok(!slot.owns("two"));
});

test("ephemeral command: no fanout, replay, concurrent sends, or revoked delivery", async () => {
	const broker = channels();
	const command = { cmd: "play", query: "synthetic" };
	assert.equal(await broker.dispatch("a", command), false);
	let id = "",
		allowed = true;
	const player = broker.connect(
		"a",
		() => allowed,
		(value) => {
			id = value;
		},
		new Grant(),
	);
	assert.equal(
		broker.connect(
			"a",
			() => true,
			() => {},
			new Grant(),
		),
		undefined,
	);
	const sent = broker.dispatch("a", command);
	assert.equal(await broker.dispatch("a", command), false);
	assert.equal(player.take("wrong"), null);
	assert.deepEqual(player.take(id), command);
	assert.equal(player.reply(id, true), true);
	assert.equal(await sent, true);
	assert.equal(player.take(id), null);
	const abort = new AbortController();
	const aborted = broker.dispatch("a", command, abort.signal);
	abort.abort();
	assert.equal(await aborted, false);
	assert.equal(player.take(id), null);
	const revoked = broker.dispatch("a", command);
	allowed = false;
	assert.equal(player.take(id), null);
	assert.equal(await revoked, false);
	allowed = true;
	const closed = broker.dispatch("a", command);
	player.close();
	assert.equal(await closed, false);
	assert.equal(player.take(id), null);
});

test(
	"Roam server: exact conversation, session and principal; revoke when Pi is shared",
	{ timeout: 60000 },
	async (t) => {
		const server = await testServer({ plugins }, ctx);
		t.after(() => server.close(ctx));
		const user = await owner(server, ctx);
		const browser = await server.client(user, ctx);
		const session = await sessionFor(server, user);
		const worker = await server.client({ kind: "worker", session }, ctx);
		const other = await server.client({ kind: "worker", session: crypto.randomUUID() }, ctx);
		const params = { session, conversation: "1", tab: crypto.randomUUID() };
		const dispatch = (client, conversation = "1") =>
			client.root(async (c) => (await c.get(MusicSender, { conversation })).dispatch({ cmd: "pause" }, c), ctx);
		await assert.rejects(dispatch(browser));
		await assert.rejects(worker.root(async (c) => c.get(MusicReceiver, params), ctx));
		assert.equal(await dispatch(worker), false);
		await browser.root(async (c) => {
			const receiver = await c.get(MusicReceiver, params);
			assert.equal(await dispatch(worker), false);
			assert.equal(await receiver.enable({}, c), true);
			assert.equal(await dispatch(other), false);
			assert.equal(await dispatch(worker, "2"), false);
			const sent = dispatch(worker);
			for (let i = 0; i < 100 && !receiver.pending.value; i++) await new Promise((r) => setTimeout(r, 10));
			const id = receiver.pending.value;
			assert.ok(id);
			assert.deepEqual(await receiver.take({ id }, c), { cmd: "pause" });
			assert.equal(await receiver.reply({ id, value: true }, c), true);
			assert.equal(await sent, true);
			assert.equal(await receiver.take({ id }, c), null);
			const pi = (await thingsStore(server.host, ctx)).pi;
			const { workspace } = await server.host.root(
				async (root) =>
					makeWorkspace(
						await root.get(Things, {}),
						SessionWorkspace,
						{
							workspace: pi,
							by: { kind: "person", person: user.person },
							name: "Unrelated session",
							input: {},
						},
						root,
					),
				ctx,
			);
			const additional = await person(server, { name: "Additional", in: [workspace] }, ctx);
			const guest = await server.client(additional, ctx);
			await assert.rejects(guest.root(async (g) => g.get(MusicReceiver, params), ctx));
			await new Promise((r) => setTimeout(r, 150));
			assert.equal(await dispatch(worker), false);
			await assert.rejects(
				browser.root(async (c) => c.get(MusicReceiver, { ...params, tab: crypto.randomUUID() }), ctx),
			);
		}, ctx);
	},
);

test(
	"a chat card never grants access; only the requesting personal page may claim it, once",
	{ timeout: 60000 },
	async (t) => {
		const server = await testServer({ plugins }, ctx);
		t.after(() => server.close(ctx));
		const user = await owner(server, ctx);
		const browser = await server.client(user, ctx);
		const session = await sessionFor(server, user);
		const worker = await server.client({ kind: "worker", session }, ctx);
		const params = { session, conversation: "1", tab: crypto.randomUUID() };
		const send = (client, conversation = "1") =>
			client.root(async (c) => (await c.get(AccessSender, { conversation })).offer({ author: user.person }, c), ctx);
		await assert.rejects(send(browser));
		await assert.rejects(worker.root(async (c) => c.get(AccessOffer, params), ctx));
		const offline = await send(worker);
		await browser.root(async (c) => {
			const page = await c.get(AccessOffer, params);
			const claim = (id) => page.claim({ id }, c);
			assert.equal(await claim(offline), false);
			const first = await send(worker);
			const second = await send(worker);
			assert.equal(await claim(first), false);
			assert.equal(await claim(await send(worker, "2")), false);
			assert.equal(await claim(second), true);
			assert.equal(await claim(second), false);
			const other = await c.get(AccessOffer, { ...params, tab: crypto.randomUUID() });
			const id = await send(worker);
			assert.equal(await claim(id), false);
			assert.equal(await other.claim({ id }, c), false);
			assert.deepEqual(
				await worker.root(async (w) => (await w.get(MusicSender, { conversation: "1" })).request(find, w), ctx),
				{ error: "not_shared" },
			);
		}, ctx);
	},
);

test("a real Roam worker dispatches a scripted personal command", { timeout: 60000 }, async (t) => {
	const server = await testServer({ plugins: [...plugins, TEST_MODEL_PROVIDER] }, ctx);
	const withoutDebug = [
		{
			kind: "host",
			error: { kind: "registry_undeclared", plugins: [basename(music)], registry: "anulman.debug.catalog" },
		},
	];
	t.after(() => server.close(ctx));
	const by = await owner(server, ctx);
	const pi = (await thingsStore(server.host, ctx)).pi;
	const provider = await testModelProvider(
		server,
		{
			workspace: pi,
			by,
			script: [
				callAnswer("music_jukebox", { action: { op: "restrict-viewers" } }),
				callAnswer("music_access", {}),
				callAnswer("speech_music", { cmd: "pause" }),
				callAnswer("codemode", {
					code: `const found=await tools.music__search({text:"aura",sort:"title"}); const edited=await tools.music__queue({cmd:"replace",ids:found.entries.map(e=>e.id).reverse()});return await tools.music__queue({cmd:"inspect"})`,
				}),
				"done",
			],
		},
		ctx,
	);
	const { workspace: session } = await server.host.root(
		async (c) =>
			makeWorkspace(
				await c.get(Things, {}),
				SessionWorkspace,
				{
					workspace: pi,
					by: { kind: "person", person: by.person },
					name: "Personal",
					input: { model: { provider, model: "faux-1", thinking: "off" } },
				},
				c,
			),
		ctx,
	);
	const browser = await server.client(by, ctx);
	await assert.rejects(
		browser.root((c) => c.get(Jukebox, { session, tab: crypto.randomUUID() }), ctx),
		{ code: "forbidden" },
	);
	await browser.root(async (c) => {
		const prompt = await c.get(AccessOffer, { session, conversation: "1", tab: crypto.randomUUID() });
		const receiver = await c.get(MusicReceiver, { session, conversation: "1", tab: crypto.randomUUID() });
		assert.equal(await receiver.enable({}, c), true);
		await server.host.root(
			async (c) =>
				(await c.get(SessionControl, { session })).send(
					{ text: "Limit viewers to listening and pause here", author: by, requestId: "test" },
					c,
				),
			ctx,
		);
		for (let i = 0; i < 120 && !receiver.pending.value; i++) await new Promise((r) => setTimeout(r, 50));
		assert.deepEqual(server.errors, withoutDebug);
		assert.ok(prompt.card.value);
		assert.ok(receiver.pending.value);
		let last = receiver.pending.value;
		assert.deepEqual(await receiver.take({ id: last }, c), { cmd: "pause" });
		assert.equal(await receiver.reply({ id: last, value: true }, c), true);
		const page = fixture(2);
		for (const [command, response] of [
			[{ cmd: "search", search: { text: "aura", sort: "title" } }, page],
			[{ cmd: "replace", ids: page.entries.map((e) => e.id).reverse() }, state],
			[
				{ cmd: "inspect" },
				{
					...state,
					offset: 0,
					entries: page.entries
						.slice()
						.reverse()
						.map((e, position) => ({ ...e, position })),
				},
			],
		]) {
			for (let i = 0; i < 100 && receiver.pending.value === last; i++) await new Promise((r) => setTimeout(r, 50));
			assert.notEqual(receiver.pending.value, last, JSON.stringify(command));
			last = receiver.pending.value;
			assert.deepEqual(await receiver.take({ id: last }, c), command);
			assert.equal(await receiver.reply({ id: last, value: response }, c), true);
		}
		assert.deepEqual(server.errors, withoutDebug);
	}, ctx);
});
const state = { revision: 151, total: 2, phase: "idle", current: -1 };
const find = { cmd: "search", search: { text: "aura" } };
function fixture(size = 2) {
	const entries = Array.from({ length: size }, (_, i) => ({ id: crypto.randomUUID(), title: `Aura ${i}` }));
	return { total: size, offset: 0, entries, facets: { artist: [], album: [], type: [], directory: [] } };
}

test("invalid and sensitive player responses never become tool metadata", () => {
	for (const text of [
		"/fixture/anon/private",
		"C:\\Fixture\\Anon",
		"https://site.invalid/a",
		"Bearer sample",
		"token=sensitive",
		"sk-synthetic_token",
		"<input>",
	]) {
		const page = fixture();
		page.entries[0].title = text;
		page.entries[1].artist = "AC/DC";
		page.facets.artist = [{ count: 1, value: text }];
		const result = browserReply(find, page);
		assert.equal(result.entries[0].title, "[hidden]");
		assert.equal(result.entries[1].artist, "AC/DC");
		assert.equal(result.facets.artist[0].value, "[hidden]");
	}
	assert.deepEqual(browserReply(find, { ...fixture(), extra: "test" }), { error: "invalid" });
	assert.deepEqual(browserReply(find, fixture(21)), { error: "invalid" });
	assert.deepEqual(browserReply({ cmd: "clear", revision: 2 }, fixture()), { error: "invalid" });
	assert.deepEqual(browserReply(find, "malformed"), { error: "invalid" });
});

test("catalog reply size is capped before redaction, not after", () => {
	const page = fixture(20);
	for (const entry of page.entries) {
		for (const field of ["title", "artist", "album", "type", "directory", "filename"])
			entry[field] = "\u0001".repeat(42);
	}
	page.entries[0].title += "x".repeat(32768 - JSON.stringify(page).length);
	const reply = () => browserReply(find, page);
	assert.equal(reply().entries[0].title, "[hidden]");
	page.entries[0].title += "x";
	assert.deepEqual(reply(), { error: "invalid" });
});

test("unified consent, live revoke, cross-scope ids and stale revisions", async () => {
	const broker = channels();
	let id = "";
	assert.deepEqual(await broker.request("a", find), { error: "not_shared" });
	const connect = () =>
		broker.connect(
			"a",
			() => true,
			(v) => {
				id = v;
			},
			new Grant(),
		);
	let player = connect();
	assert.deepEqual(await broker.request("b", find), { error: "not_shared" });
	const sent = broker.request("a", find);
	assert.equal(player.reply(id, fixture()), false);
	assert.deepEqual(player.take(id), find);
	assert.equal(player.reply(id, true), false);
	const page = fixture(),
		raw = page.entries[0].id;
	assert.equal(player.reply(id, page), true);
	assert.equal(player.reply(id, page), false);
	const handle = (await sent).entries[0].id;
	assert.notEqual(handle, raw);
	const edit = { cmd: "replace", ids: [handle] };
	const pending = broker.request("a", edit);
	assert.deepEqual(player.take(id), { cmd: "replace", ids: [raw] });
	assert.equal(player.reply(id, state), true);
	assert.deepEqual(await pending, state);
	assert.deepEqual(await broker.request("a", { cmd: "start", revision: 99 }), { error: "stale" });
	const revoked = broker.request("a", { cmd: "inspect" });
	player.take(id);
	player.close();
	assert.equal(player.reply(id, state), false);
	assert.deepEqual(await revoked, { error: "unconfirmed" });
	player = connect();
	assert.deepEqual(await broker.request("a", edit), { error: "stale" });
	assert.deepEqual(await broker.request("a", { cmd: "start", revision: 151 }), { error: "stale" });
	player.close();
});

test("authorized searches and queue operations do not exhaust a grant", () => {
	const grant = new Grant();
	const folder = { cmd: "search", search: { directory: "Synthetic" } };
	for (let i = 0; i < 30; i++) {
		assert.deepEqual(grant.prepare(folder), folder);
		const page = fixture(20);
		const { entries } = grant.project(folder, page);
		const edit = { cmd: "append", ids: entries.map((e) => e.id) };
		assert.deepEqual(grant.prepare(edit), { cmd: "append", ids: page.entries.map((e) => e.id) });
		assert.deepEqual(grant.prepare({ cmd: "inspect" }), { cmd: "inspect" });
	}
});

test("the handle cache expires old ids without redirecting them or splitting duplicate entries", () => {
	const grant = new Grant();
	const page = fixture(20);
	const [first, second] = grant.project(find, page).entries;
	for (let i = 1; i < 50; i++) grant.project(find, fixture(20));
	const recent = grant.project(find, { ...page, entries: [page.entries[0], page.entries[0]] });
	assert.deepEqual(recent.entries, [first, first]);
	grant.project(find, fixture(1));
	const edit = (id) => grant.prepare({ cmd: "replace", ids: [id] });
	assert.deepEqual(edit(first.id), { cmd: "replace", ids: [page.entries[0].id] });
	assert.deepEqual(edit(second.id), { error: "stale" });
	const next = grant.project(find, page).entries[1];
	assert.notEqual(next.id, second.id);
	assert.deepEqual(edit(next.id), { cmd: "replace", ids: [page.entries[1].id] });
	assert.deepEqual(edit(second.id), { error: "stale" });
});
async function sessionFor(server, user) {
	const pi = (await thingsStore(server.host, ctx)).pi;
	const { workspace } = await server.host.root(
		async (c) =>
			makeWorkspace(
				await c.get(Things, {}),
				SessionWorkspace,
				{ workspace: pi, by: { kind: "person", person: user.person }, name: "Synthetic controls", input: {} },
				c,
			),
		ctx,
	);
	return workspace;
}

function receipt() {
	return { id: crypto.randomUUID(), browser: crypto.randomUUID(), library: crypto.randomUUID() };
}

async function contextFor(t) {
	let server = await testServer({ plugins }, ctx);
	t.after(() => server.close(ctx));
	const user = await owner(server, ctx);
	const session = await sessionFor(server, user);
	const params = { session, conversation: "1", tab: crypto.randomUUID() };
	const saved = receipt();
	let browser = await server.client(user, ctx);
	let worker = await server.client({ kind: "worker", session }, ctx);
	const preference = async (library) =>
		browser.root(
			async (c) =>
				(await c.get(MyPreferences, { key: remembered.name })).set(
					{ version: 1, value: library ? `${library}.test.only` : "" },
					c,
				),
			ctx,
		);
	await preference(saved.library);
	return {
		saved,
		session,
		user,
		params,
		preference,
		get server() {
			return server;
		},
		get browser() {
			return browser;
		},
		forget: async (id) => browser.root(async (c) => (await c.get(MusicPermissions, {})).forget({ id }, c), ctx),
		dispatch: async () =>
			worker.root(async (c) => (await c.get(MusicSender, { conversation: "1" })).dispatch({ cmd: "pause" }, c), ctx),
		ask: async (cmd) =>
			worker.root(async (c) => (await c.get(MusicSender, { conversation: "1" })).request(cmd, c), ctx),
		run: (f, scope = {}) =>
			browser.root(
				async (c) => f(await c.get(MusicReceiver, { ...params, tab: crypto.randomUUID(), ...scope }), c),
				ctx,
			),
		restart: async () => {
			server = await server.restart(ctx);
			browser = await server.client(user, ctx);
			worker = await server.client({ kind: "worker", session }, ctx);
		},
	};
}

test(
	"saved permission requires current personal connection and exact scope; settings forget ends pending work",
	{ timeout: 60000 },
	async (t) => {
		const env = await contextFor(t),
			{ saved } = env;
		await env.run(async (receiver, c) => {
			assert.equal(await receiver.remember({ ...saved, library: crypto.randomUUID() }, c), false);
			assert.equal(await receiver.remember(saved, c), true);
			assert.equal(await receiver.enable({}, c), false);
		});
		await env.restart();
		for (const scope of [{ conversation: "2" }, { session: await sessionFor(env.server, env.user) }]) {
			await env.run(async (receiver, c) => assert.equal(await receiver.restore(saved, c), false), scope);
		}
		await env.run(async (receiver, c) => {
			for (const field of ["id", "library", "browser"])
				assert.equal(await receiver.restore({ ...saved, [field]: crypto.randomUUID() }, c), false);
			assert.equal(await receiver.remember(saved, c), false);
			assert.equal(await receiver.restore(saved, c), true);
			const pending = env.ask(find);
			for (let i = 0; i < 100 && !receiver.pending.value; i++) await new Promise((r) => setTimeout(r, 10));
			const id = receiver.pending.value;
			assert.deepEqual(await receiver.take({ id }, c), find);
			assert.equal(await env.forget(saved.id), true);
			assert.equal(await receiver.reply({ id, value: fixture() }, c), false);
			assert.deepEqual(await pending, { error: "unconfirmed" });
			assert.equal(await env.dispatch(), false);
			assert.equal(receiver.revoked.value, true);
		});
		await env.run(async (receiver, c) => {
			assert.equal(await receiver.restore(saved, c), false);
			assert.equal(await receiver.remember(saved, c), false);
		});
	},
);
async function respond(env, receiver, c, command, value) {
	const last = receiver.pending.value;
	const sent = env.ask(command);
	for (let i = 0; i < 100 && last === receiver.pending.value; i++) await new Promise((r) => setTimeout(r, 10));
	const id = receiver.pending.value;
	assert.notEqual(id, last);
	assert.deepEqual(await receiver.take({ id }, c), command);
	assert.equal(await receiver.reply({ id, value }, c), true);
	return sent;
}

test("exhausted legacy grants restore without reusing handles or request ids", { timeout: 60000 }, async (t) => {
	const env = await contextFor(t),
		{ saved } = env;
	let previous, old;
	const fixturePage = fixture(20);
	await env.run(async (receiver, c) => {
		assert.equal(await receiver.remember(saved, c), true);
		previous = (await respond(env, receiver, c, find, fixturePage)).entries[0].id;
		old = receiver.pending.value;
	});
	const db = new DatabaseSync(join(env.server.dataDir, "server", "anulman.music-grants.sqlite"));
	try {
		assert.equal(db.prepare("UPDATE grants SET requests=0, tracks=0 WHERE revoked=0").run().changes, 1);
	} finally {
		db.close();
	}
	await env.restart();
	await env.run(async (receiver, c) => {
		assert.equal(await receiver.restore(saved, c), true);
		assert.equal(await receiver.take({ id: old }, c), null);
		assert.equal(await receiver.reply({ id: old, value: fixturePage }, c), false);
		assert.deepEqual(await env.ask({ cmd: "replace", ids: [previous] }), { error: "stale" });
		const newHandle = (await respond(env, receiver, c, find, fixturePage)).entries[0].id;
		assert.notEqual(newHandle, previous);
		for (let i = 0; i < 25; i++) {
			const page = await respond(env, receiver, c, find, fixture(5));
			assert.equal(page.entries.length, 5);
		}
		const inspected = { ...state, entries: [], offset: 0 };
		assert.deepEqual(await respond(env, receiver, c, { cmd: "inspect" }, inspected), inspected);
		assert.equal(await env.forget(saved.id), true);
		assert.deepEqual(await env.ask(find), { error: "not_shared" });
	});
	await env.restart();
	await env.run(async (receiver, c) => assert.equal(await receiver.restore(saved, c), false));
});

test("sharing Pi while a remembered player is connected cancels pending work and revokes access", async (t) => {
	const env = await contextFor(t);
	const prior = [...env.server.errors];
	await env.run(async (receiver, c) => {
		assert.equal(await receiver.remember(env.saved, c), true);
		const pending = env.dispatch();
		for (let i = 0; i < 100 && !receiver.pending.value; i++) await new Promise((r) => setTimeout(r, 10));
		assert.ok(receiver.pending.value);
		const viewer = await person(env.server, { name: "Viewer", in: [env.session], role: "viewer" }, ctx);
		assert.equal(await pending, false);
		await assert.rejects(env.run(() => {}));
		assert.deepEqual(env.server.errors, prior);
		assert.equal(await env.dispatch(), false);
		const store = await thingsStore(env.server.host, ctx);
		await store.unsetRole({ workspace: env.session, party: { kind: "person", person: viewer.person } }, ctx);
	});
	await env.run(async (receiver, c) => {
		assert.equal(await receiver.restore(env.saved, c), false);
		assert.equal(await receiver.enable({}, c), true);
	});
	assert.deepEqual(env.server.errors, prior);
});

test("personal role loss invalidates remembered grants even without active player", { timeout: 60000 }, async (t) => {
	const env = await contextFor(t);
	await env.run(async (receiver, c) => assert.equal(await receiver.remember(env.saved, c), true));
	const workspace = await sessionFor(env.server, env.user);
	const guest = await person(env.server, { name: "Additional", in: [workspace] }, ctx);
	await assert.rejects(env.run(() => {}));
	const store = await thingsStore(env.server.host, ctx);
	await store.unsetRole({ workspace, party: { kind: "person", person: guest.person } }, ctx);
	await env.run(async (receiver, c) => {
		assert.equal(await receiver.restore(env.saved, c), false);
		assert.equal(await receiver.enable({}, c), true);
	});
});

test("a replacement saved library revokes live music access", { timeout: 60000 }, async (t) => {
	const env = await contextFor(t);
	await env.run(async (receiver, c) => {
		assert.equal(await receiver.remember(env.saved, c), true);
		await env.preference(crypto.randomUUID());
		for (let i = 0; i < 100 && !receiver.revoked.value; i++) await new Promise((r) => setTimeout(r, 10));
		assert.equal(receiver.revoked.value, true);
		assert.equal(await env.dispatch(), false);
	});
	await env.preference(env.saved.library);
	await env.run(async (receiver, c) => assert.equal(await receiver.restore(env.saved, c), false));
});

test(
	"forget before create is final; missing or archived sessions cannot open a receiver",
	{ timeout: 60000 },
	async (t) => {
		const env = await contextFor(t);
		assert.equal(await env.forget(env.saved.id), true);
		await env.run(async (receiver, c) => assert.equal(await receiver.remember(env.saved, c), false));
		await assert.rejects(env.run(() => {}, { session: crypto.randomUUID() }));
		const store = await thingsStore(env.server.host, ctx);
		await store.setArchived({ parent: store.pi, workspace: env.session, archived: true }, ctx);
		await assert.rejects(env.run(() => {}));
	},
);

test("remembered chat guard distinguishes restored access from uninterrupted access", async (t) => {
	const env = await contextFor(t);
	const read = () => env.run(async (receiver) => receiver.guard.value);
	const first = await read();
	assert.equal(await read(), first);
	const store = await thingsStore(env.server.host, ctx);
	const archive = (archived) => store.setArchived({ parent: store.pi, workspace: env.session, archived }, ctx);
	await archive(true);
	await assert.rejects(read());
	await archive(false);
	assert.notEqual(await read(), first);
});
test("library guard survives a transport gap but not preference removal and restoration", async (t) => {
	const { AudioSource } = await import("../output-registry.ts");
	const env = await contextFor(t);
	const { server, browser, user, saved } = env;
	await env.run(async (receiver, c) => assert.equal(await receiver.remember(saved, c), true));
	const guard = (client) => client.root(async (c) => (await c.get(AudioSource, {})).guard.value, ctx);
	const initial = await guard(browser);
	const second = await server.client(user, ctx);
	assert.equal(await guard(second), initial);
	await env.run(async (receiver, c) => assert.equal(await receiver.restore(saved, c), true));
	await env.preference("");
	await env.preference(saved.library);
	assert.notEqual(await guard(second), initial);
	await env.run(async (receiver, c) => assert.equal(await receiver.restore(saved, c), false));
});

test("taking a control is not acceptance; receipts are one-use and scoped to the live command", async () => {
	const broker = channels();
	let id;
	const player = broker.connect(
		"test",
		() => true,
		(next) => {
			id = next;
		},
		new Grant(),
	);
	const resume = { cmd: "resume" };
	const rejected = broker.dispatch("test", resume);
	assert.equal(player.reply(id, true), false);
	assert.deepEqual(player.take(id), resume);
	assert.equal(player.take(id), null);
	assert.equal(player.reply(id, fixture()), false);
	assert.equal(player.reply(id, false), true);
	assert.equal(await rejected, false);
	const old = id;
	const unconfirmed = broker.dispatch("test", resume);
	assert.deepEqual(player.take(id), resume);
	assert.equal(player.reply(old, true), false);
	player.close();
	assert.equal(player.reply(id, true), false);
	assert.equal(await unconfirmed, null);
});

test(
	"local transport requires a signed-in page, one exact claim and no private grant",
	{ timeout: 60000 },
	async (t) => {
		const server = await testServer({ plugins }, ctx);
		t.after(() => server.close(ctx));
		const user = await owner(server, ctx);
		const session = await sessionFor(server, user);
		const worker = await server.client({ kind: "worker", session }, ctx);
		const params = { session, conversation: "1", tab: crypto.randomUUID() };
		const { person: author } = user;
		const issue = () =>
			server.host.root(
				async (c) =>
					(await c.get(SignIns, {})).issue(
						{
							person: author,
							name: user.name,
							provider: "test",
							subject: author,
							label: "synthetic",
							kind: "browser",
						},
						c,
					),
				ctx,
			);
		const pageFor = ({ signIn }) => ({ root: (fn) => server.host.root(fn, ctx, { principal: { ...user, signIn } }) });
		const browser = pageFor(await issue()),
			sibling = pageFor(await issue());
		const request = (cmd = "resume", conversation = "1") =>
			worker.root(async (c) => (await c.get(MusicSender, { conversation })).control({ author, cmd }, c), ctx);
		await assert.rejects(worker.root((c) => c.get(LocalControls, params), ctx));
		const offline = await request();
		await browser.root(async (c) => {
			const page = await c.get(LocalControls, params);
			assert.equal(await page.arm({}, c), true);
			const claim = ({ card: id }, cmd = "resume") => page.claim({ id, cmd }, c);
			assert.equal(await claim(offline), false);
			assert.equal(await claim(await request("resume", "2")), false);
			const older = await request(),
				latest = await request("play");
			assert.equal(await claim(older), false);
			assert.equal(await claim(latest, "next"), false);
			await sibling.root(async (s) => {
				const other = await s.get(LocalControls, params);
				assert.equal(await other.claim({ id: latest.card, cmd: "resume" }, s), false);
			}, ctx);
			assert.equal(await claim(latest), true);
			assert.equal(await claim(latest), false);
			const stale = await request("pause");
			await sibling.root(async (s) => {
				const second = await s.get(LocalControls, { ...params, tab: crypto.randomUUID() });
				assert.equal(await second.arm({}, s), true);
				assert.equal(await claim(stale, "pause"), false);
				const disputed = await request();
				assert.equal(await claim(disputed), false);
				assert.equal(await second.claim({ id: disputed.card, cmd: "resume" }, s), false);
			}, ctx);
			await worker.root(async (w) => {
				const sender = await w.get(MusicSender, { conversation: "1" });
				assert.equal(await sender.dispatch({ cmd: "play", query: "synthetic" }, w), false);
				assert.deepEqual(await sender.request(find, w), { error: "not_shared" });
			}, ctx);
			const pending = await request();
			const receiver = await c.get(MusicReceiver, params);
			assert.equal(await receiver.enable({}, c), true);
			assert.equal(await claim(pending), false);
			const sent = request();
			for (let i = 0; i < 100 && !receiver.pending.value; i++) await new Promise((r) => setTimeout(r, 10));
			const id = receiver.pending.value;
			assert.deepEqual(await receiver.take({ id }, c), { cmd: "resume" });
			assert.equal(await receiver.reply({ id, value: false }, c), true);
			assert.equal(await sent, false);
			assert.equal(page.offer.value, null);
		}, ctx);
	},
);
