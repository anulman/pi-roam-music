import assert from "node:assert/strict";
import test from "node:test";
import { source } from "../source.ts";
import { prepareSwitch } from "../switch-source.ts";
import { Output } from "./fixture.ts";

const label = { id: "private", title: "fixture" };
const fresh = () => new AbortController().signal;

test("preflight reuses the authorized native server response", async () => {
	let requests = 0;
	const blob = new Blob(["fixture"], { type: "audio/mpeg" });
	const file = source({
		...label,
		load: async () => {
			requests++;
			return blob;
		},
	});
	await prepareSwitch(file.item, new Output(), fresh());
	assert.equal(await file.item.blob!(fresh()), blob);
	assert.equal(requests, 1);
	file.close();
	await assert.rejects(async () => file.item.blob!(fresh()));
});

test("range preflight reuses the resolved source only on the authorized route", async () => {
	let requests = 0;
	const output = Object.assign(new Output(), { acceptsFlac: (header: Uint8Array) => header.length === 42 });
	output.state.route = "range";
	const file = source({
		...label,
		type: "flac",
		load: async () => {
			throw Error();
		},
		stream: () => ({
			size: 0,
			resolve: async (_, route, accepts) => {
				assert.equal(route, "range");
				assert(accepts(new Uint8Array(42)));
				requests++;
				return 80000000;
			},
			read: async () => new Uint8Array(),
		}),
	});
	await prepareSwitch(file.item, output, fresh());
	assert.equal(await file.item.resolve!(fresh(), "range", output.acceptsFlac), 80000000);
	await assert.rejects(file.item.resolve!(fresh(), "blob", output.acceptsFlac));
	assert.equal(requests, 1);
	file.close();
	await assert.rejects(file.item.resolve!(fresh(), "range", output.acceptsFlac));
});

test("preflight checks a single 42-byte FLAC header without retrying a rejected source", async () => {
	const reads: number[] = [];
	const output = Object.assign(new Output(), { acceptsFlac: () => false });
	const file = source({
		...label,
		type: "flac",
		file: {
			size: 3000000,
			read: async (start, count, _, purpose) => {
				assert.equal(start, 0);
				assert.equal(purpose, "warm");
				reads.push(count);
				return new Uint8Array(count);
			},
		},
	});
	await assert.rejects(prepareSwitch(file.item, output, fresh()));
	assert.deepEqual(reads, [42]);
	file.close();
});

for (const [riff, wave, valid] of [
	["RIFF", "WAVE", true],
	["RF64", "WAVE", true],
	["RIFX", "WAVE", true],
	["RIFF", "AVI ", false],
	["junk", "WAVE", false],
] as const)
	test(`probe ${riff} ${wave} container in the bounded prefix`, async () => {
		const output = new Output();
		const data = new Uint8Array(64);
		data.set(new TextEncoder().encode(riff));
		data.set(new TextEncoder().encode(wave), 8);
		const file = source({ ...label, type: "wav", load: async () => new Blob([data], { type: "audio/wav" }) });
		const probe = prepareSwitch(file.item, output, fresh());
		if (valid) await probe;
		else await assert.rejects(probe);
		file.close();
	});

test("a retained native route after Voice ends uses the actual playback path, not the public Voice snapshot", async () => {
	const output = Object.assign(new Output(), { preparedRoute: () => "blob" as const, acceptsFlac: () => true });
	const blob = new Blob(["fixture"]);
	const file = source({
		...label,
		type: "flac",
		load: async () => blob,
		stream: () => ({
			size: 0,
			resolve: async (_, route) => {
				assert.equal(route, "blob");
				return blob;
			},
			read: async () => new Uint8Array(),
		}),
	});
	assert.equal(output.snapshot().route, undefined);
	await prepareSwitch(file.item, output, fresh());
	assert.equal(await file.item.resolve!(fresh(), "blob", output.acceptsFlac), blob);
	file.close();
	const range = source({ ...label, type: "flac", file: { size: 1000, read: async () => assert.fail() } });
	await assert.rejects(prepareSwitch(range.item, output, fresh()), /Incompatible/);
	range.close();
});
