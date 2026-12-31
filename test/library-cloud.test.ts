import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { begin, dropbox } from "../library-cloud-provider.ts";
import { serveCloud } from "../library-cloud-server.ts";

const subfolder = "/custom";
const settings = () => begin("public-example", subfolder);
const file = {
	".tag": "file",
	name: "Song.flac",
	id: "id:flac",
	rev: "abcdef123",
	path_lower: "/custom/song.flac",
	size: 3_000_000_000,
};
const root = { ".tag": "folder", id: "id:root", path_lower: subfolder };
const scope = "files.metadata.read files.content.read";
const signal = new AbortController().signal;
function fixture() {
	const state = {
		folder: { ...root } as Record<string, unknown>,
		file: { ...file } as Record<string, unknown>,
		scope,
		calls: 0,
		refreshes: 0,
		range: `bytes 2-3/${file.size}`,
		bytes: [2, 3],
		page: { entries: [file], has_more: false } as Record<string, unknown>,
		after: () => {},
		verifier: "",
		beforeRoot: () => {},
	};
	const fetcher: typeof fetch = async (url, init) => {
		state.calls++;
		assert.equal(init?.credentials, "omit");
		assert.equal(init?.redirect, "error");
		assert(init?.signal);
		if (url === "https://api.dropboxapi.com/oauth2/token") {
			const params = new URLSearchParams(String(init.body));
			if (params.has("code")) state.verifier = params.get("code_verifier") || "";
			else {
				assert.equal(params.get("refresh_token"), "renew");
				state.refreshes++;
			}
			return Response.json({
				scope: state.scope,
				token_type: "bearer",
				access_token: "access",
				refresh_token: "renew",
				expires_in: 3600,
			});
		}
		const h = new Headers(init.headers);
		assert.equal(h.get("Authorization"), "Bearer access");
		if (url === "https://content.dropboxapi.com/2/files/download") {
			assert.equal(h.get("Range"), "bytes=2-3");
			assert.deepEqual(JSON.parse(h.get("Dropbox-API-Arg") || ""), { path: file.path_lower });
			state.after();
			return new Response(Uint8Array.from(state.bytes), {
				status: 206,
				headers: { "Content-Range": state.range, "Dropbox-API-Result": JSON.stringify(state.file) },
			});
		}
		const body = JSON.parse(String(init.body));
		if (url === "https://api.dropboxapi.com/2/files/get_metadata") {
			state.beforeRoot();
			assert.equal(body.path, subfolder);
			return Response.json(state.folder);
		}
		if (url === "https://api.dropboxapi.com/2/files/list_folder/continue") assert.equal(body.cursor, "repeat");
		else {
			assert.equal(url, "https://api.dropboxapi.com/2/files/list_folder");
			assert.equal(body.path, root.id);
			assert.equal(body.include_mounted_folders, false);
		}
		return Response.json(state.page);
	};
	const provider = dropbox(fetcher);
	const connect = () => provider.connect("one", settings(), "example", signal);
	return { provider, state, connect, fetcher };
}

test("offline PKCE binds authorization, lists only supported labels, reads ranges from exact large recording", async () => {
	const { provider, state } = fixture();
	const attempt = settings();
	const grant = await provider.connect("one", attempt, "example", signal);
	const query = new URL(attempt.url).searchParams;
	assert.equal(query.get("token_access_type"), "offline");
	assert.equal(query.get("scope"), scope);
	assert.equal(query.get("code_challenge"), createHash("sha256").update(state.verifier).digest("base64url"));
	assert(!attempt.url.includes(state.verifier));
	state.page.entries = ["flac", "wav", "m4a", "mp3", "txt"].map((ext) => ({
		...file,
		id: `id:${ext}`,
		name: `Song.${ext}`,
		path_lower: `/custom/song.${ext}`,
	}));
	const tracks = await provider.tracks(grant, signal);
	assert.deepEqual(
		tracks.map((t) => t.type),
		["flac", "wav", "m4a", "mp3"],
	);
	const { key, ...labels } = tracks[0];
	assert.deepEqual(labels, { title: "Song", type: "flac", size: file.size });
	delete state.file[".tag"];
	assert.deepEqual(await provider.read(grant, key, 2, 2, signal), Uint8Array.of(2, 3));
	assert.equal(state.refreshes, 1);
	const calls = state.calls;
	await assert.rejects(provider.read(grant, key, 0, 262145, signal));
	assert.equal(state.calls, calls);
	provider.forget("one");
	await provider.tracks(grant, signal);
	assert.equal(state.refreshes, 2);
});

test("no root, traversal, mounted folder, broad scopes or provider errors", async () => {
	for (const p of ["", "/", "id:folder", "/foo//", "/foo/../bar", "/./foo", "/a\\b"])
		assert.throws(() => begin("example", p));
	const { connect, state } = fixture();
	state.scope += " files.content.write";
	await assert.rejects(connect());
	state.scope = scope;
	state.folder.sharing_info = {};
	await assert.rejects(connect());
	const broken = dropbox(async () => {
		throw new Error("provider detail");
	});
	await assert.rejects(broken.connect("one", settings(), "code", signal), { message: "Dropbox unavailable" });
});

test("out-of-scope or partial catalogs fail closed", async () => {
	const { provider, state, connect } = fixture();
	const grant = await connect();
	for (const page of [
		{ entries: [{ ...file, path_lower: "/custom2/song.flac" }], has_more: false },
		{ entries: [{ ...file, sharing_info: {} }], has_more: false },
		{ entries: Array(5001).fill(file), has_more: false },
		{ entries: Array(10001).fill({}), has_more: false },
		{ entries: [], has_more: true, cursor: "repeat" },
	]) {
		state.page = page;
		await assert.rejects(provider.tracks(grant, signal));
	}
});

test("moved, replaced, truncated or late bytes never reach consumers", async () => {
	const { provider, state, connect } = fixture();
	const grant = await connect();
	const [{ key }] = await provider.tracks(grant, signal);
	const read = (active = signal) => provider.read(grant, key, 2, 2, active);
	for (const change of [
		{ rev: "ffff12345" },
		{ id: "id:other" },
		{ path_lower: "/custom2/song.flac" },
		{ sharing_info: {} },
		{ size: 42 },
	]) {
		state.file = { ...file, ...change };
		await assert.rejects(read());
	}
	state.file = file;
	state.range = "bytes 0-1/3";
	await assert.rejects(read());
	state.range = `bytes 2-3/${file.size}`;
	for (const bytes of [[2], [2, 3, 4]]) {
		state.bytes = bytes;
		await assert.rejects(read());
	}
	state.bytes = [2, 3];
	state.after = () => {
		state.folder.id = "id:replacement";
	};
	await assert.rejects(read());
	state.folder = { ...root };
	const acl = new AbortController();
	state.after = () => acl.abort();
	await assert.rejects(read(acl.signal));
});

test("personal server action, vault binding and renewal after restart (synthetic vault and provider)", async (t) => {
	const { fetcher, state } = fixture();
	t.mock.method(globalThis, "fetch", fetcher);
	let sealed: Uint8Array | undefined, binding: string | undefined;
	const transient: Uint8Array[] = [];
	const secrets = {
		async put({ value }: { value: Uint8Array }) {
			transient.push(value);
			sealed = value.slice();
			return "opaque";
		},
		async get({ token }: { token: string }) {
			assert.equal(token, "opaque");
			if (!sealed) throw new Error();
			const value = sealed.slice();
			transient.push(value);
			return value;
		},
		async remove() {
			sealed = undefined;
		},
	};
	type Page = { incarnation: string };
	type Action = {
		start: (form: Record<string, string>, ctx: Page) => Promise<string | null>;
		finish: (form: { code: string; appFolder: boolean }, ctx: Page) => Promise<string | null>;
	};
	const rows = [{ signIn: "active" }];
	const live = { get: () => ({ rows: {} }), liveQuery: () => ({ value: { rows } }), on: () => {} };
	type Factory = (
		params: object,
		principal: { kind: string; person?: string; signIn?: string },
		admitted?: object,
		source?: typeof live,
	) => Action;
	let factory!: Factory;
	function boot() {
		const host = {
			serve: (_: unknown, fn: Factory) => {
				factory = fn;
			},
		};
		return serveCloud(
			host as never,
			{} as never,
			{
				owns: () => true,
				guard: () => "",
				changed: () => {},
				binding: () => binding,
				create: async (owner, kind, name, setup) => {
					assert.deepEqual([owner, kind, name], ["owner", "dropbox", "demo"]);
					const result = await setup("one");
					assert.equal(result, "opaque");
					binding = result;
					return "one";
				},
			},
			() => ({ thing: "fixed", secrets }) as never,
		);
	}
	boot();
	assert.throws(() => factory({}, { kind: "worker" }));
	assert.throws(() => factory({}, { kind: "person", person: "owner" }));
	const remote = factory({}, { kind: "person", person: "owner", signIn: "active" }, {}, live);
	const page = { incarnation: "first", principal: { kind: "person", person: "owner", signIn: "active" } },
		form = { code: "example", appFolder: true };
	assert(await remote.start({ name: "demo", client: "public-example", folder: subfolder }, page));
	assert.equal(await remote.finish(form, { ...page, incarnation: "second" }), null);
	assert.equal(state.calls, 0);
	state.beforeRoot = () => {
		rows.length = 0;
	};
	assert.equal(await remote.finish(form, page), null);
	assert.equal(sealed, undefined);
	rows.push({ signIn: "active" });
	state.beforeRoot = () => {};
	assert(await remote.start({ name: "demo", client: "public-example", folder: subfolder }, page));
	assert.equal(await remote.finish(form, page), "one");
	assert.equal(await remote.finish(form, page), null);
	const restarted = boot();
	const [track] = await restarted.tracks("one", signal, BACKGROUND_CONTEXT);
	await assert.rejects(restarted.tracks("other", signal, BACKGROUND_CONTEXT));
	assert.equal(state.refreshes, 1);
	state.after = () => {
		binding = undefined;
	};
	await assert.rejects(restarted.read("one", track.key, 2, 2, signal, BACKGROUND_CONTEXT));
	binding = "opaque";
	await restarted.remove("one", BACKGROUND_CONTEXT);
	assert.equal(sealed, undefined);
	await assert.rejects(restarted.tracks("one", signal, BACKGROUND_CONTEXT));
	assert(transient.every((bytes) => bytes.every((b) => b === 0)));
});
