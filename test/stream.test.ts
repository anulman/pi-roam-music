import { strict as assert } from "node:assert";
import test from "node:test";
import { openFlac } from "../flac.ts";
import { local } from "../local.ts";
import { Player } from "../player.ts";
import type { FlacFile } from "../provider.ts";
import type { PCMSource } from "../shared.ts";

import { fixture } from "./flac-fixture.ts";

function source(bytes: Uint8Array): FlacFile {
	return {
		size: bytes.length,
		async read(start, n) {
			return bytes.slice(start, start + n);
		},
	};
}
const good = fixture();
const signal = new AbortController().signal;
test("compressed FLAC: seek within and across frames, stereo signs and short tail", async () => {
	const pcm = await openFlac(source(good), signal);
	for (const at of [0, 4095, pcm.frames - 2, 12345, 2048 * 4096]) {
		const [left, right] = await pcm.read(at, 2, signal);
		assert.deepEqual([...left], [Math.floor(at / 4096) / 32768, Math.floor((at + 1) / 4096) / 32768]);
		assert.equal(right[1], -1 / 32768);
	}
	await assert.rejects(pcm.read(-1, 1, signal));
	await assert.rejects(pcm.read(0, 44101, signal));
	await assert.rejects(pcm.read(pcm.frames, 1, signal));
});
test("malformed metadata, unknown duration, CRC damage, truncation and trailing data stop decoding", async () => {
	for (const i of [0, 7, 42, 47, 55]) {
		const bytes = good.slice();
		bytes[i] ^= 1;
		await assert.rejects(async () => {
			const pcm = await openFlac(source(bytes), signal);
			await pcm.read(0, 1, signal);
		});
	}
	for (const data of [good.slice(0, -1), new Uint8Array([...good, 1])]) {
		const pcm = await openFlac(source(data), signal);
		await assert.rejects(pcm.read(pcm.frames - 1, 1, signal));
	}
	const large = good.slice();
	large[4] = 0;
	large.set([129, 255, 255, 255], 42);
	await assert.rejects(openFlac(source(large), signal));
	const unknown = good.slice();
	unknown.fill(0, 22, 26);
	await assert.rejects(openFlac(source(unknown), signal));
	await assert.rejects(openFlac({ ...source(good), size: Infinity }, signal));
});
test("large decoded length in a small file chooses streaming, cancels on grant loss and retains manual pause intent", async () => {
	const p = new Player(),
		lib = local([new File([good], "fixture.flac")]);
	p.connect("x", lib, 0);
	p.configureShared("x", true);
	p.receiver.prepare();
	let pulls = 0,
		paused = 0;
	let stream: PCMSource | undefined;
	p.receiver.ready({
		sampleRate: 44100,
		epoch: 1,
		available: true,
		revoke() {},
		async decode() {
			throw Error("unexpected decode");
		},
		async stream(data) {
			stream = data;
			await data.read(0, 44100, signal);
			return {
				duration: data.frames / data.sampleRate,
				position: () => 2,
				play() {
					pulls++;
					return true;
				},
				pause() {
					paused++;
				},
				dispose() {},
				quiet() {},
			};
		},
	});
	try {
		p.execute({ cmd: "append", ids: [lib.tracks[0].id] });
		p.control({ cmd: "play" });
		for (let i = 0; i < 10 && p.phase === "loading"; i++) await new Promise((resolve) => setImmediate(resolve));
		assert.equal(stream?.frames, 4096 * 4096);
		assert.equal(pulls, 1);
		assert.equal(p.phase, "playing");
		p.revokeAccess();
		assert.equal(paused, 1);
		assert.equal(p.phase, "paused");
		assert.equal(p.position, 2);
		assert.equal(p.seek(42, p.seekToken), true);
		assert.equal(p.position, 42);
		await p.play();
		assert.equal(pulls, 2);
		p.revokeAccess();
		assert.equal(paused, 1);
	} finally {
		p.disconnect();
	}
});
