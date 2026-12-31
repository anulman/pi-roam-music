import assert from "node:assert/strict";
import test from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { type JukeView, sharePage } from "../commands/jukebox.ts";
import type { Driver, Listener } from "../driver-contract.ts";
import { local, localFormat } from "../local.ts";
import { Player } from "../player.ts";
import { relayTrack, Sender, sendPage, transfer } from "../relay.ts";
import { Output } from "./fixture.ts";

const id = crypto.randomUUID(),
	key = crypto.randomUUID();
const row = { key, insertedAt: 1, title: "Twin", duration: 0 };
const size = 2 ** 32 + 42;
const share = { key, insertedAt: 1, size, id, type: "flac", mine: false, expires: Date.now() + 1800000 };
const view: JukeView = {
	queue: [row],
	share,
	guard: "reader",
	lease: "fixture",
	barrier: "stop",
	revision: 1,
	epoch: 1,
	index: 0,
	local: "buffering",
	admin: false,
	manage: false,
	allowViewers: false,
	playing: 0,
	joined: 0,
	seq: 0,
	pos: 0,
	at: 0,
	rate: 1,
};
const session = "session" as SessionId;
const fresh = () => new AbortController().signal;
const path = () => `/x/anulman.music/share/${crypto.randomUUID()}`;
function fixture() {
	const player = new Player(),
		out = new Output();
	let voice: ReturnType<NonNullable<Driver["voiceOutput"]>> = "idle";
	const listen: NonNullable<Driver["listen"]> = (_, prior) => {
		let active = false;
		const listener: Listener = {
			tab: crypto.randomUUID(),
			get active() {
				return active;
			},
			resumable: true,
			interrupt() {
				active = false;
			},
			release() {
				active = false;
			},
			rejected() {
				return false;
			},
			advance(_, __, source) {
				if (active) return;
				prior?.release();
				active = true;
				if (!source.start(0)) source.leave("Failed");
			},
		};
		return listener;
	};
	const driver = Object.assign(out, { listen, voiceOutput: () => voice, preparedRoute: () => out.state.route });
	player.bindPort("reader", () => driver);
	return {
		player,
		out,
		driver,
		voice(next: typeof voice) {
			voice = next;
			out.dispatchEvent(new Event("change"));
		},
	};
}

test("blank reader plays only the explicitly chosen share, no grant or implicit renewal", async () => {
	const { player, out, voice } = fixture();
	assert.equal(player.library, undefined);
	assert(!player.belongsTo("reader"));
	assert(!player.join(session, { ...view, share: undefined }));
	assert(!player.join(session, { ...view, share: { ...share, insertedAt: 2 } }));
	assert(player.join(session, view));
	const listener = player.listener!;
	player.follow(listener, view, 0);
	const file = out.items!.current;
	assert.equal(file.size, size);
	assert.equal(file.rangeOnly, true);
	assert(!file.blob);
	assert.equal(player.library, undefined);
	assert.deepEqual(player.control({ cmd: "play" }), { error: "unavailable" });
	const policy = () => out.commands.filter((c) => c.type === "configure").at(-1)!;
	assert(policy().shared && policy().lock && policy().ranges);
	voice("pending");
	player.follow(listener, view, 0);
	assert.equal(player.listener, listener);
	voice("shared");
	player.follow(listener, { ...view, share: { ...share, id: crypto.randomUUID() } }, 0);
	assert(!player.listener);
	assert(!file.available?.());
	assert.match(player.errorFor(session, { ...view, share: undefined }), /Sharing ended/);
	assert(policy().shared);
	assert.equal(out.commands.filter((c) => c.type === "play").length, 1);
	voice("idle");
	assert(!policy().shared && policy().idleVoice && !policy().ranges);
});

test("current exact local pairing wins and is not disturbed by expiry", () => {
	const { player, out } = fixture();
	const track = { id: "private", title: row.title, load: async () => new Blob(["a"]) };
	player.connect("reader", { name: "source", tracks: [track] }, 0);
	player.pairs(session).pair(row, track);
	assert(player.join(session, view));
	player.follow(player.listener!, view, 0);
	assert(out.items!.current.blob);
	player.follow(player.listener!, { ...view, share: undefined }, 0);
	assert.equal(out.state.phase, "playing");
});
for (const block of ["solo", "pending", "held", "retained", "other-generation"] as const)
	test(`veto before reading or replacing the current renderer: ${block}`, () => {
		const { player, out, voice } = fixture();
		const track = { id: "p", title: "Twin", load: async () => new Blob(["a"]) };
		player.connect("reader", { name: "source", tracks: [track] }, 0);
		player.pairs(session).pair(row, track);
		assert(player.join(session, view));
		player.follow(player.listener!, view, 0);
		const old = player.listener!;
		if (block === "retained") out.state.route = "blob";
		else if (block !== "other-generation") voice(block);
		const commands = out.commands.length;
		assert(
			!player.join(
				"other" as SessionId,
				block === "other-generation" ? { ...view, share: { ...share, key: "different" } } : view,
				old,
			),
		);
		assert.equal(out.commands.length, commands);
		assert.equal(player.listener, old);
		assert(old.output.active);
	});

test("pending Voice after grant, before dispatch cancels join and preserves the Voice policy until idle", () => {
	const { player, out, voice } = fixture();
	assert(player.join(session, view));
	voice("pending");
	player.follow(player.listener!, view, 0);
	assert(!player.listener);
	assert.equal(out.commands.filter((c) => c.type === "play").length, 0);
	voice("idle");
	assert.equal(out.commands.filter((c) => c.type === "configure").at(-1)?.idleVoice, true);
});

test("malformed paths and aborted requests never access the tab credential", async () => {
	let reads = 0;
	Object.defineProperty(globalThis, "sessionStorage", {
		configurable: true,
		value: {
			getItem() {
				reads++;
				return null;
			},
		},
	});
	for (const bad of [
		"",
		"https://example.invalid/",
		`/${path()}`,
		`${path()}?secret`,
		`${path()}#x`,
		`${path()}/..`,
		path().toUpperCase(),
	])
		await assert.rejects(transfer(async () => bad, id, 0, 1, fresh()));
	const abort = new AbortController();
	await assert.rejects(
		transfer(
			async () => {
				abort.abort();
				return path();
			},
			id,
			0,
			1,
			abort.signal,
		),
	);
	assert.equal(reads, 0);
});

test("only the requested aligned tail is sliced and sent, with a private single-use ticket", async (t) => {
	Object.defineProperty(globalThis, "location", { configurable: true, value: { origin: "https://example.invalid" } });
	Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: { getItem: () => "synthetic" } });
	const calls: number[][] = [];
	const sparse = {
		size,
		slice(start: number, end: number) {
			calls.push([start, end]);
			return new Blob([new Uint8Array(end - start)]);
		},
	} as File;
	const page = { id, request: crypto.randomUUID(), start: size - 42, count: 42 };
	const request = t.mock.method(globalThis, "fetch", async (_: unknown, init: RequestInit) => {
		assert.equal(init.credentials, "omit");
		assert.equal(init.redirect, "error");
		assert.equal(init.mode, "same-origin");
		assert.equal(init.cache, "no-store");
		assert.equal(init.method, "PUT");
		assert.equal((init.body as ArrayBuffer).byteLength, 42);
		assert.equal(new Headers(init.headers).get("Authorization"), "Bearer synthetic");
		return new Response(null, { status: 204 });
	});
	await assert.rejects(sendPage(sparse, { ...page, count: 43 }, async () => path(), fresh()));
	await assert.rejects(sendPage(sparse, { ...page, start: 1, count: sharePage }, async () => path(), fresh()));
	assert.deepEqual(calls, []);
	await sendPage(
		sparse,
		page,
		async (r) => {
			assert.deepEqual(r, { ...page, write: true });
			return path();
		},
		fresh(),
	);
	assert.deepEqual(calls, [[size - 42, size]]);
	assert.equal(request.mock.callCount(), 1);
});

test("read exact unaligned range, deny wrong status, identity, short, long or encoded pages", async (t) => {
	Object.defineProperty(globalThis, "location", { configurable: true, value: { origin: "https://example.invalid" } });
	Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: { getItem: () => "synthetic" } });
	const start = size - 9,
		count = 8;
	const range = `bytes ${start}-${start + count - 1}/${size}`;
	const file = relayTrack(share, "fixture", async () => path()).file!;
	let mode = "ok";
	t.mock.method(globalThis, "fetch", async (_: unknown, init: RequestInit) => {
		assert.equal(new Headers(init.headers).get("Range"), `bytes=${start}-${start + count - 1}`);
		return new Response(new Uint8Array(mode === "long" ? 9 : mode === "short" ? 7 : count), {
			status: mode === "full" ? 200 : 206,
			headers: {
				"Content-Range": mode === "wrong" ? "wrong" : range,
				ETag: mode === "etag" ? "wrong" : `"${id}"`,
				"Content-Encoding": mode === "compressed" ? "gzip" : "identity",
			},
		});
	});
	assert.equal((await file.read(start, count, fresh())).length, count);
	for (mode of ["long", "short", "full", "wrong", "etag", "compressed"])
		await assert.rejects(file.read(start, count, fresh()));
});

for (const mode of ["lost", "short", "cancel", "obsolete", "replace", "network", "revoke"] as const)
	test(`publisher retires only on current local file loss: ${mode}`, async () => {
		const data = Promise.withResolvers<ArrayBuffer>();
		const file = { size: 42, slice: () => ({ arrayBuffer: () => data.promise }) } as unknown as File;
		const grant = new AbortController();
		const sender = new Sender(file, grant.signal);
		const demand = { id, start: 0, count: 42, request: crypto.randomUUID() };
		const results: boolean[] = [];
		let calls = 0;
		const supply = async () => {
			calls++;
			throw Error("Network unavailable");
		};
		const serve = (pages: (typeof demand)[]) => sender.serve(id, pages, supply, (lost) => results.push(lost));
		serve([demand]);
		serve([demand]);
		if (mode === "cancel" || mode === "obsolete") serve([]);
		if (mode === "replace") sender.close();
		if (mode === "revoke") grant.abort();
		if (mode === "network" || mode === "obsolete") data.resolve(new ArrayBuffer(42));
		else if (mode === "short") data.resolve(new ArrayBuffer(41));
		else data.reject(Error("File no longer available"));
		await new Promise((resolve) => setImmediate(resolve));
		assert.deepEqual(results, mode === "network" ? [false] : mode === "lost" || mode === "short" ? [true] : []);
		assert.equal(calls, mode === "network" ? 1 : 0);
	});

test("obsolete local reads count against the four-page bound until settled", async () => {
	const reads: ReturnType<typeof Promise.withResolvers<ArrayBuffer>>[] = [];
	const file = {
		size: 42,
		slice: () => ({
			arrayBuffer: () => {
				const next = Promise.withResolvers<ArrayBuffer>();
				reads.push(next);
				return next.promise;
			},
		}),
	} as unknown as File;
	const sender = new Sender(file, fresh());
	for (let i = 0; i < 15; i++)
		sender.serve(
			id,
			[{ id, start: 0, count: 42, request: crypto.randomUUID() }],
			async () => assert.fail(),
			() => assert.fail(),
		);
	assert.equal(reads.length, 4);
	for (const task of reads) task.reject();
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(reads.length, 5);
	sender.close();
	reads[4].reject();
});

test("publisher accepts selected local audio without granting transfer from a library provider", () => {
	const audio = local([
		new File(["a"], "song.mp3"),
		new File(["b"], "clip.WAV"),
		new File(["c"], "voice", { type: "audio/ogg" }),
		new File(["d"], "raw.bin"),
	]);
	assert.deepEqual(audio.tracks.map(localFormat), ["mp3", "wav", "audio/ogg"]);
	assert.equal(localFormat({ ...audio.tracks[0] }), undefined);
});

test("unsupported receiver refuses without requesting bytes or disturbing private output", () => {
	const { player, out } = fixture();
	const [track] = local([new File(["a"], "song.mp3")]).tracks;
	player.connect("reader", { name: "private", tracks: [track] }, 0);
	assert(player.playOnly(track));
	const before = out.commands.length;
	for (const type of ["mp3", "audio/ogg", "wav"]) {
		const v = { ...view, share: { ...share, type } };
		assert.match(player.relayIssue(v), /stream/);
		assert(!player.join(session, v));
	}
	assert.equal(out.commands.length, before);
	assert.equal(out.state.phase, "playing");
});

for (const outcome of ["ok", "profile", "cancel", "generation", "pending", "revoked", "private"] as const)
	test(`WAV admission: ${outcome}`, async (t) => {
		const { player, driver, out, voice } = fixture();
		const length = 81920044;
		const v = { ...view, share: { ...share, size: length, type: "audio/x-wav" } };
		Object.assign(driver, {
			supports: (mime: string, route: string) =>
				route === "blob" || (mime === "audio/wav; codecs=1" && route === "range"),
			acceptsWave: (header: Uint8Array, size: number) =>
				header.length === 44 && size === length && outcome !== "profile" && outcome !== "private",
		});
		Object.defineProperty(globalThis, "location", {
			configurable: true,
			value: { origin: "https://example.invalid" },
		});
		Object.defineProperty(globalThis, "sessionStorage", {
			configurable: true,
			value: { getItem: () => "synthetic" },
		});
		const fetch = t.mock.method(globalThis, "fetch", async (_: unknown, init: RequestInit) => {
			assert.equal(new Headers(init.headers).get("Range"), "bytes=0-43");
			return new Response(new Uint8Array(44), {
				status: 206,
				headers: { ETag: `"${id}"`, "Content-Range": `bytes 0-43/${length}` },
			});
		});
		const playing = outcome === "private";
		if (playing) {
			const [track] = local([new File(["a"], "song.mp3")]).tracks;
			player.connect("reader", { name: "private", tracks: [track] }, 0);
			assert(player.playOnly(track));
		}
		const before = out.commands.length;
		assert(player.join(session, v));
		const candidate = player.candidate!;
		assert(candidate);
		player.follow(candidate, v, 0, async () => path());
		if (outcome === "cancel") player.leave(candidate);
		if (outcome === "pending") voice("pending");
		await new Promise((resolve) => setImmediate(resolve));
		player.follow(
			candidate,
			outcome === "generation"
				? { ...v, share: { ...v.share, id: crypto.randomUUID() } }
				: outcome === "revoked"
					? { ...v, share: undefined }
					: v,
			0,
			async () => path(),
		);
		assert(!player.candidate);
		assert.equal(fetch.mock.callCount(), outcome === "cancel" ? 0 : 1);
		const commands = out.commands.slice(before);
		assert.equal(commands.filter((c) => c.type === "play").length, outcome === "ok" ? 1 : 0);
		assert.equal(commands.filter((c) => c.type === "stop").length, 0);
		if (playing) assert.equal(out.state.phase, "playing");
		if (outcome === "profile" || playing) {
			assert.match(player.errorFor(session, v), /WAV profile/);
			assert.equal(player.errorFor(session, { ...v, share: undefined }), "");
			assert.equal(
				player.errorFor(session, {
					...v,
					queue: [{ ...row, insertedAt: 2 }],
					share: { ...v.share, insertedAt: 2 },
				}),
				"",
			);
			assert.equal(player.errorFor(session, { ...v, share: { ...v.share, id: crypto.randomUUID() } }), "");
			assert.equal(player.errorFor("other" as SessionId, v), "");
			assert.equal(player.errorFor(session, { ...v, guard: "new" }), "");
		}
		if (outcome === "ok") assert.equal(out.items?.current.mime, "audio/wav; codecs=1");
		else if (!playing && outcome !== "pending")
			assert(commands.filter((c) => c.type === "configure").at(-1)?.idleVoice);
	});

test("late probe rejection cannot overwrite the replacement session error", async () => {
	const { player, driver } = fixture();
	Object.assign(driver, { supports: () => true, acceptsWave: () => false });
	const wav = { ...view, share: { ...share, type: "wav" } };
	const pending = Promise.withResolvers<string>();
	assert(player.join(session, wav));
	const old = player.candidate!;
	player.follow(old, wav, 0, () => pending.promise);
	player.leave(old);
	assert(player.join(session, view));
	player.leave(player.listener!, "Current access lost");
	pending.reject(Error("stale"));
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(player.errorFor(session, view), "Current access lost");
});

test("revoke during a pending probe cannot leave an alert on the next recording", async () => {
	const { player, driver, out } = fixture();
	Object.assign(driver, { supports: () => true, acceptsWave: () => false });
	const wav = { ...view, share: { ...share, type: "wav" } };
	const pending = Promise.withResolvers<string>();
	assert(player.join(session, wav));
	const old = player.candidate!;
	player.follow(old, wav, 0, () => pending.promise);
	player.follow(old, { ...wav, share: undefined }, 0);
	const next = {
		...view,
		queue: [{ ...row, insertedAt: 2 }],
		share: { ...share, id: crypto.randomUUID(), insertedAt: 2, type: "mp3" },
	};
	pending.resolve(path());
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(player.errorFor(session, next), "");
	assert.match(player.relayIssue(next), /can’t stream/);
	assert(!player.listener && !player.candidate);
	assert(!out.commands.some((c) => c.type === "play"));
});
for (const cmd of ["pause", "talk"] as const)
	test(`one-time ${cmd} leaves only this listener without a library`, () => {
		const { player, out } = fixture();
		assert(player.join(session, view));
		player.follow(player.listener!, view, 0);
		assert(!player.localCue("reader", "other" as SessionId));
		assert(!player.localCue("other", session));
		const cue = player.localCue("reader", session);
		assert(cue);
		for (const op of ["next", "previous", "resume"] as const) assert(!player.localAction("reader", session, cue, op));
		assert.equal(out.snapshot().phase, "playing");
		assert(player.localAction("reader", session, cue, cmd));
		assert.equal(out.snapshot().phase, "idle");
		assert(!player.listener);
		assert(!player.localCue("reader", session));
		assert(!player.localAction("reader", session, cue, "resume"));
	});
