import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";

test("trusted preparation, later authorized silent FLAC on Voice output, no track autoplay or mic", async () => {
	const engine = resolve(process.env.AUDIO_PLUGIN, "coordinator.ts");
	const music = resolve(process.env.MUSIC_PLUGIN ?? ".", "player.ts");
	const bytes = await readFile(process.env.SILENT_FLAC);
	const code = (
		await build({
			stdin: {
				contents: `import {Player} from ${JSON.stringify(music)};import {createCoordinator} from ${JSON.stringify(engine)};
 window.p=new Player();const p=window.p;window.calls={html:0,loads:0,sources:0,mic:0};
 HTMLMediaElement.prototype.play=async()=>{calls.html++;throw Error('forbidden')};
 navigator.mediaDevices.getUserMedia=()=>{calls.mic++;throw Error('forbidden')};
 const bytes=new Uint8Array(${JSON.stringify([...bytes])});
 const t={id:'sample',title:'silent',load:async()=>{calls.loads++;return new Blob([bytes],{type:'audio/flac'})}};
 p.connect('owner',{name:'synthetic',tracks:[t]},0);p.execute({cmd:'append',ids:[t.id]});
 const coordinator=createCoordinator(()=>p.receiver);const button=document.querySelector('button');button.onclick=async event=>{
 const ticket=event.isTrusted?coordinator.begin():undefined;if(!ticket)return;
 const ctx=window.ctx=new AudioContext();const create=ctx.createBufferSource.bind(ctx);ctx.createBufferSource=()=>{calls.sources++;return create()};await ctx.resume();ticket.attach(ctx);
 }`,
				resolveDir: process.cwd(),
			},
			bundle: true,
			write: false,
		})
	).outputFiles[0].text;
	const browser = await chromium.launch({
		executablePath: process.env.CHROMIUM_BIN,
		args: ["--autoplay-policy=user-gesture-required"],
	});
	try {
		const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
		await page.route("**/*", (req) => req.fulfill({ contentType: "text/html", body: "<button>Prepare</button>" }));
		await page.goto("https://synthetic.invalid");
		await page.addScriptTag({ content: code });
		await page.click("button");
		assert.equal(await page.evaluate(() => window.p.sharedReady), false);
		await page.evaluate(() => {
			window.p.configureShared("owner", true);
			document.querySelector("button").click();
		});
		assert.equal(await page.evaluate(() => window.p.sharedReady), false);
		await page.click("button");
		await page.waitForFunction(() => window.p.sharedReady);
		await page.waitForFunction(() => !navigator.userActivation.isActive);
		assert.deepEqual(await page.evaluate(() => window.calls), { html: 1, loads: 0, sources: 0, mic: 0 });
		await page.evaluate(() => window.p.control({ cmd: "start", revision: window.p.queue.revision }));
		await page.waitForFunction(() => window.p.sharedPlaying, null, { timeout: 4000 });
		await page.evaluate(() => {
			window.p.pause(true);
			window.p.control({ cmd: "resume" });
		});
		assert.equal(await page.evaluate(() => window.p.sharedPlaying), true);
		await page.evaluate(() => window.ctx.suspend());
		await page.waitForFunction(() => window.p.queueState().needsTap, null, { timeout: 3000 });
		await page.evaluate(async () => {
			await window.ctx.resume();
			window.p.lifecycle();
			window.p.control({ cmd: "resume" });
		});
		assert.equal(await page.evaluate(() => window.p.phase), "paused");
		assert.deepEqual(await page.evaluate(() => window.calls), { html: 1, loads: 1, sources: 2, mic: 0 });
		await page.evaluate(async () => {
			window.p.disconnect();
			await window.ctx.close();
		});
	} finally {
		await browser.close();
	}
});
