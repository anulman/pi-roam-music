import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";

test("two browser tabs, process restart, clear race and forget", async () => {
	const code = (
		await build({
			stdin: {
				contents: `import {encryptGrant, eraseKey} from './providers/cloud/vault.ts';import {openQueue} from './providers/cloud/queue-store.ts';Object.assign(window,{encryptGrant,eraseKey,openQueue})`,
				resolveDir: process.cwd(),
			},
			bundle: true,
			write: false,
		})
	).outputFiles[0].text;
	const dir = await mkdtemp(join(tmpdir(), "music-synthetic-"));
	let ctx;
	async function open() {
		ctx = await chromium.launchPersistentContext(dir, { executablePath: process.env.CHROMIUM_BIN });
		await ctx.route("**/*", (r) => r.fulfill({ contentType: "text/html", body: "<main></main>" }));
	}
	async function tab() {
		const p = await ctx.newPage();
		await p.goto("https://synthetic.invalid");
		await p.addScriptTag({ content: code });
		return p;
	}
	try {
		await open();
		const a = await tab(),
			b = await tab();
		const credential = await a.evaluate(() => window.encryptGrant("owner", { appKey: "fixture", refresh: "fake" }));
		const attach = async (p) =>
			p.evaluate(async (c) => {
				window.journal = await window.openQueue("owner", c);
				return window.journal.initial;
			}, credential);
		const store = async (p, v) => p.evaluate((value) => window.journal.write(value), v);
		const value = { items: ["A", "A", "B"], cue: 1, seconds: 32 };
		const empty = { items: [], cue: -1, seconds: 0 };
		await attach(a);
		await attach(b);
		assert.equal(await store(a, value), true);
		assert.equal(await store(b, empty), false);
		assert.deepEqual(await attach(b), value);
		assert.equal(await store(b, empty), true);
		assert.equal(await store(a, value), false);
		assert.equal(await attach(a), undefined);
		assert.equal(await store(a, value), true);
		await ctx.close();
		await open();
		const c = await tab();
		assert.deepEqual(await attach(c), value);
		await assert.rejects(c.evaluate((c) => window.openQueue("other", c), credential));
		await c.evaluate((c) => window.eraseKey(c), credential);
		assert.equal(await store(c, value), false);
		await assert.rejects(attach(c));
	} finally {
		await ctx?.close();
		await rm(dir, { recursive: true, force: true });
	}
});
