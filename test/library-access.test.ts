import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BACKGROUND_CONTEXT, type Ctx, type PersonId } from "@earendil-works/pi-roam/v1";
import type { HttpRequest } from "@earendil-works/pi-roam/v1/server";
import type { LibraryBackend } from "../library-backend.ts";
import { LibraryLedger } from "../library-ledger.ts";
import { Catalog } from "../library-stream.ts";
import { Player } from "../player.ts";
import { bind } from "./fixture.ts";

const owner = "o" as PersonId,
	peer = "a" as PersonId,
	other = "b" as PersonId;
const people = () => [owner, peer, other];
const online = () => true;

test("durable opt-in, owner-only grants with independent revocation epochs and tombstone-before-cleanup", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "library-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const path = join(dir, "libraries.db");
	const first = new LibraryLedger(path, people);
	const id = await first.create(owner, "dropbox", "Only me", async () => "opaque");
	const guard = first.guard(id);
	assert.deepEqual(first.list(peer, online), []);
	assert.equal(first.grant(peer, id, guard, peer, true), false);
	assert.equal(first.grant(owner, id, guard, "absent" as PersonId, true), false);
	assert(first.grant(owner, id, guard, peer, true));
	assert.equal(first.grant(owner, id, guard, other, true), false);
	assert.equal(await first.remove(peer, id, first.guard(id), async () => assert.fail()), false);
	first.close();
	const store = new LibraryLedger(path, people);
	const view = () => store.list(peer, online)[0];
	assert.deepEqual(store.tokens(), ["opaque"]);
	const { epoch } = view();
	assert(!("grants" in view()));
	assert(!JSON.stringify(view()).includes("opaque"));
	assert(store.grant(owner, id, store.guard(id), other, true));
	assert.equal(view().epoch, epoch);
	const second = store.list(other, online)[0];
	assert(store.grant(owner, id, store.guard(id), peer, false));
	assert(!view());
	assert(store.grant(owner, id, store.guard(id), peer, true));
	assert.notEqual(view().epoch, epoch);
	assert(!store.accessible(peer, id, epoch));
	assert(store.accessible(other, id, second.epoch));
	store.changed(id);
	assert(!store.accessible(other, id, second.epoch));
	await store.remove(owner, id, store.guard(id), async () => {
		assert(!view());
		assert.equal(store.binding(id), "opaque");
		assert.deepEqual(store.tokens(), []);
	});
	assert(!store.binding(id));
	store.close();
	const last = new LibraryLedger(path, people);
	assert.deepEqual(last.list(owner, online), []);
	last.close();
});

test("catalog, sign-in, selected revision, bounded range and delayed response all recheck viewer", async () => {
	const pending = Promise.withResolvers<Uint8Array>();
	let calls = 0,
		permitted = true;
	const tracks = Array.from({ length: 101 }, (_, n) => ({
		title: "Duplicate",
		size: 4_500_000_000,
		key: `/private/file/${n}`,
		type: "mp3",
	}));
	const source: LibraryBackend = {
		online,
		tracks: async () => tracks,
		async read(id, key, start, count) {
			assert.deepEqual([id, key, start, count], ["source", tracks[1].key, 3, 2]);
			calls++;
			return calls === 1 ? new Uint8Array([1, 2]) : pending.promise;
		},
		async remove() {},
	};
	const catalog = new Catalog(source, {
		id: "source",
		person: peer,
		epoch: "grant",
		signIn: "one",
		valid: () => permitted,
	});
	assert(await catalog.load(BACKGROUND_CONTEXT));
	const page = catalog.page(0);
	assert(page);
	assert.equal(page.items.length, 100);
	assert.equal(catalog.page(100)?.items.length, 1);
	assert.notEqual(page.items[0].id, page.items[1].id);
	assert(!JSON.stringify(page).includes("private"));
	const caller = (person: string, signIn: string) =>
		({
			principal: { kind: "person", person, name: "same", signIn },
			abortSignal: new AbortController().signal,
		}) as unknown as Ctx;
	const request = (person: string, signIn: string, range = "bytes=3-4", track = page.items[1].id) =>
		catalog.handle(
			{
				method: "GET",
				headers: new Headers({ authorization: "synthetic", range }),
				query: new URLSearchParams(),
				params: { track },
			} as unknown as HttpRequest,
			caller(person, signIn),
		);
	for (const denied of [
		request(peer, "other"),
		request(other, "one"),
		request(peer, "one", "bytes=3-4", "wrong"),
		request(peer, "one", "bytes=0-262144"),
		request(peer, "one", "bytes=1-"),
	])
		assert.equal((await denied).kind, "error");
	assert.equal(calls, 0);
	const allowed = await request(peer, "one");
	assert(allowed.kind === "bytes");
	assert.deepEqual(await allowed.read(3, 2, caller(peer, "one")), new Uint8Array([1, 2]));
	const inflight = request(peer, "one");
	assert.equal(calls, 2);
	permitted = false;
	pending.resolve(new Uint8Array([1, 2]));
	assert.equal((await inflight).kind, "error");
	assert.equal(catalog.page(0), null);
	await assert.rejects(async () => allowed.read(3, 2, caller(peer, "one")));
	catalog.close();
});

test("named player refuses model discovery, old Audio and a stale asynchronous replacement", async () => {
	const p = new Player();
	const driver = bind(p);
	const track = {
		id: "item",
		title: "private",
		type: "mp3",
		file: {
			size: 300000000,
			async read() {
				throw Error();
			},
		},
	};
	p.connect("owner", { named: "library", guard: "epoch", name: "Library", tracks: [track] }, p.generation);
	assert.deepEqual(p.control({ cmd: "inspect" }), { error: "unavailable" });
	assert.deepEqual(p.control({ cmd: "play", query: "private" }), { error: "unavailable" });
	assert(!p.playable(track));
	const permit = Promise.withResolvers<boolean>();
	Object.assign(driver, { supports: () => true, acceptsCompressed: async () => permit.promise });
	const start = p.playLibrary(track);
	p.disconnect();
	permit.resolve(true);
	assert(!(await start));
	assert(!driver.items);
});

test("private transport resumes the selected named track without a chat grant or delegated skips", async () => {
	const player = new Player(),
		driver = bind(player);
	Object.assign(driver, { supports: () => true, acceptsCompressed: async () => true });
	const named = (id: string) => ({
		id,
		title: "Known title",
		type: "mp3",
		file: {
			size: 10_000_000,
			async read() {
				throw Error();
			},
		},
	});
	const tracks = [named("1"), named("2")];
	player.connect("owner", { named: "album", guard: "epoch", name: "Private", tracks }, 0);
	assert(await player.playLibrary(tracks[0]));
	player.execute({ cmd: "append", ids: ["2"] });
	player.pause();
	const session = "s" as import("@earendil-works/pi-roam/v1").SessionId;
	const cue = player.localCue("owner", session);
	assert(cue);
	assert(!cue.includes("Known title"));
	assert(!player.localCue("other", session));
	assert(!player.localAction("owner", session, cue, "next", true));
	assert(player.localAction("owner", session, cue, "resume"));
	assert.equal(player.queue.current, 0);
	assert.equal(player.phase, "playing");
	player.disconnect();
	assert(!player.localAction("owner", session, cue, "resume"));
});

test("slow preflight cannot replace a newer resume or carry over to another output", async () => {
	const player = new Player(),
		driver = bind(player);
	const pending = Promise.withResolvers<boolean>();
	const tracks = ["a", "b"].map((id) => ({
		id,
		title: id,
		type: "m4a",
		file: {
			size: 1_000_000,
			async read() {
				throw Error();
			},
		},
	}));
	Object.assign(driver, {
		supports: () => true,
		acceptsCompressed: async (file: { title: string }) => file.title === "a" || pending.promise,
	});
	player.connect("owner", { named: "only", guard: "epoch", name: "Recordings", tracks }, 0);
	assert(await player.playLibrary(tracks[0]));
	player.pause();
	const delayed = player.playLibrary(tracks[1]);
	player.play();
	pending.resolve(true);
	assert(!(await delayed));
	assert.equal(player.track, tracks[0]);
	driver.live.abort();
	const next = bind(player);
	Object.assign(next, { supports: () => true, acceptsCompressed: async () => false });
	assert(!(await player.playLibrary(tracks[0])));
	assert(!next.items);
});

test("losing a role during discovery, removing a recipient and deleting an owner all fail closed", async () => {
	const roles = people();
	const store = new LibraryLedger(":memory:", () => roles);
	const id = await store.create(owner, "local", "Private", async () => "manifest");
	assert(store.grant(owner, id, store.guard(id), peer, true));
	const { epoch } = store.list(peer, online)[0];
	const listing = Promise.withResolvers<{ title: string; size: number; type: string; key: string }[]>();
	const source: LibraryBackend = {
		online,
		tracks: () => listing.promise,
		async read() {
			assert.fail("no delivery permitted");
		},
		async remove() {},
	};
	const catalog = new Catalog(source, {
		id,
		person: peer,
		signIn: "signed",
		epoch,
		valid: () => !!store.accessible(peer, id, epoch),
	});
	const load = catalog.load(BACKGROUND_CONTEXT);
	roles.splice(roles.indexOf(peer), 1);
	listing.resolve([{ title: "Only after consent", size: 42, type: "wav", key: "do not issue" }]);
	assert(!(await load));
	assert.equal(catalog.page(0), null);
	assert.deepEqual(store.list(peer, online), []);
	await store.forget([peer], async () => assert.fail("not owner"));
	roles.push(peer);
	assert(!store.accessible(peer, id, epoch));
	assert.deepEqual(store.list(peer, online), []);
	let retired = "";
	await store.forget([owner], async (_, library) => {
		retired = library;
	});
	assert.equal(retired, id);
	assert.deepEqual(store.list(owner, online), []);
	store.close();
});
