import assert from "node:assert/strict";
import test from "node:test";
import { type LocalDemand, type LocalEntry, localLimit, localPage } from "../library-local.ts";
import { FileLost, selectFolder, uploadPage } from "../library-local-picker.ts";
import { LocalRelay, validEntries } from "../library-local-relay.ts";

function file(path: string, lastModified = 1) {
	const fixture = new File([new Uint8Array([5, 4, 3, 2, 1])], path.split("/").at(-1)!, { lastModified });
	return Object.defineProperty(fixture, "webkitRelativePath", { value: path });
}
const signal = () => new AbortController().signal;

test("only selected File snapshots and exact basename labels; no directory labels, path reopens or setup reads", async () => {
	const files = [
		file("Private/one/Twin.FLAC"),
		file("Private/two/Twin.flac"),
		file("Private/a.mp3"),
		file("Private/b.m4a"),
		file("Private/c.wav"),
		file("Private/.hidden/d.wav"),
		file("Private/no.txt"),
	];
	for (const f of files) f.slice = () => assert.fail("unexpected read");
	const a = await selectFolder(files);
	const b = await selectFolder(files.toReversed());
	assert.deepEqual(
		a.entries.map((e) => [e.title, e.type]),
		[
			["Twin", "flac"],
			["Twin", "flac"],
			["a", "mp3"],
			["b", "m4a"],
			["c", "wav"],
		],
	);
	assert.equal(a.manifest, b.manifest);
	assert.match(a.manifest, /^[0-9a-f]{64}$/);
	assert.doesNotMatch(JSON.stringify(a.entries), /Private|one|two/);
	assert.equal(a.selected.get(a.entries[0].key), files[0]);
	assert.equal(a.selected.get(a.entries[1].key), files[1]);
	assert(!b.selected.has(a.entries[0].key));
	assert.notEqual((await selectFolder([file("Private/one/Twin.FLAC", 2), ...files.slice(1)])).manifest, a.manifest);
	assert.notEqual((await selectFolder([file("Private/other/Twin.FLAC"), ...files.slice(1)])).manifest, a.manifest);
	assert(!validEntries([a.entries[0], a.entries[0]]));
});
test("unscoped, ambiguous, mixed, duplicate paths and empty selections fail closed", async () => {
	for (const path of [
		"a.wav",
		"/a.wav",
		"x/../b.wav",
		"x/./b.wav",
		"x//b.wav",
		"x/a\\b.wav",
		"X:/b.wav",
		"x/\u202eb.wav",
		"x/.c.wav",
		"x/note.txt",
	])
		await assert.rejects(selectFolder([file(path)]));
	await assert.rejects(selectFolder([file("x/a.wav"), file("y/a.wav")]));
	await assert.rejects(selectFolder([file("x/a.wav"), file("x/a.wav")]));
});
test("metadata budget counts eligible entries, never silently truncates large folders", async () => {
	const files = Array.from(
		{ length: localLimit },
		(_, i) => ({ webkitRelativePath: `x/${i}.mp3`, name: `${i}.mp3`, size: 2 ** 35, lastModified: i }) as File,
	);
	assert.equal((await selectFolder([...files, file("x/readme.txt")])).entries.length, localLimit);
	await assert.rejects(selectFolder([...files, file("x/another.wav")]), /smaller/);
});
test("browser never reads arbitrary IDs or more than requested; file loss closes instead of substitution", async () => {
	const f = file("x/a.wav");
	const { entries, selected } = await selectFolder([f]);
	const page = { key: entries[0].key, start: 1, count: 2, request: crypto.randomUUID() };
	const reads: number[][] = [];
	f.slice = (start, end) => {
		reads.push([start!, end!]);
		return new Blob([]);
	};
	for (const invalid of [
		{ key: "../x" },
		{ start: -1 },
		{ start: 4 },
		{ start: 0.5 },
		{ count: 0 },
		{ count: localPage + 1 },
		{ request: "../path" },
	])
		await assert.rejects(uploadPage(selected, { ...page, ...invalid }, signal()), /Invalid/);
	assert.deepEqual(reads, []);
	await assert.rejects(uploadPage(selected, page, signal()), FileLost);
	assert.deepEqual(reads, [[1, 3]]);
});

function fixture() {
	const relay = new LocalRelay();
	const key = crypto.randomUUID();
	const entries: LocalEntry[] = [{ key, size: 2 ** 35, type: "flac", title: "Twin" }];
	let valid = true;
	let pages: LocalDemand[] = [];
	relay.sources.set("id", {
		owner: "owner",
		signIn: "sender",
		entries,
		valid: () => valid,
		notify: (p) => {
			pages = p;
		},
		close: () => {
			pages = [];
		},
	});
	return {
		relay,
		key,
		pages: () => pages,
		revoke: () => {
			valid = false;
		},
		read: (stop = signal()) => relay.read("id", key, 2 ** 34 + 1, 3, stop),
	};
}
async function* body(count: number) {
	assert.equal(count, 3);
	yield Uint8Array.of(1);
	yield Uint8Array.of(2, 3);
}

test("single use demand pins sender sign-in, exact range and size even above 4GiB; no cache", async () => {
	const { relay, key, pages, read } = fixture();
	assert.deepEqual(pages(), []);
	await assert.rejects(relay.read("id", "wrong", 0, 1, signal()));
	await assert.rejects(relay.read("id", key, 0, localPage + 1, signal()));
	await assert.rejects(relay.read("id", key, 2 ** 35 - 1, 2, signal()));
	const p = read();
	const [{ request }] = pages();
	assert.deepEqual(pages(), [{ request, key, start: 2 ** 34 + 1, count: 3 }]);
	assert(!(await relay.upload("reader", "sender", request, "3", body, signal())));
	assert(!(await relay.upload("owner", "alternate", request, "3", body, signal())));
	assert(!(await relay.upload("owner", "sender", request, "2", body, signal())));
	assert(await relay.upload("owner", "sender", request, "3", body, signal()));
	assert.deepEqual(await p, Uint8Array.of(1, 2, 3));
	assert(!(await relay.upload("owner", "sender", request, "3", body, signal())));
	assert.deepEqual(pages(), []);
	const again = read();
	assert.notEqual(pages()[0].request, request);
	relay.close("id");
	await assert.rejects(again);
	await assert.rejects(read());
});
test("source capacity, partial uploads, disconnect and reader abort release reservations", async () => {
	const { relay, pages, read } = fixture();
	const stop = new AbortController();
	const pending = Array.from({ length: 4 }, () => assert.rejects(read(stop.signal)));
	await assert.rejects(read());
	const [a, b, c, d] = pages();
	const never = Promise.withResolvers<void>();
	const upload = relay.upload(
		"owner",
		"sender",
		a.request,
		"3",
		async function* () {
			yield Uint8Array.of(1);
			await never.promise;
		},
		signal(),
	);
	assert(!(await relay.upload("owner", "sender", a.request, "3", body, signal())));
	assert(
		!(await relay.upload(
			"owner",
			"sender",
			b.request,
			"3",
			async function* () {
				yield Uint8Array.of(1);
			},
			signal(),
		)),
	);
	assert(
		!(await relay.upload(
			"owner",
			"sender",
			c.request,
			"3",
			async function* () {
				yield new Uint8Array(4);
			},
			signal(),
		)),
	);
	stop.abort();
	await Promise.all(pending);
	assert(!(await upload));
	never.resolve();
	assert(!(await relay.upload("owner", "sender", d.request, "3", body, signal())));
	assert.equal(relay.pending.size, 0);
	assert.deepEqual(pages(), []);
});
test("sign-out or disconnect during last chunk cannot fulfill an outstanding read", async () => {
	for (const action of ["revoke", "close"]) {
		const { relay, pages, read, revoke } = fixture();
		const denied = assert.rejects(read());
		assert(
			!(await relay.upload(
				"owner",
				"sender",
				pages()[0].request,
				"3",
				async function* () {
					yield Uint8Array.of(1, 2, 3);
					if (action === "revoke") revoke();
					else relay.close("id");
				},
				signal(),
			)),
		);
		await denied;
		assert(!relay.online("id"));
		assert.equal(relay.pending.size, 0);
	}
});
