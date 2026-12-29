import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";

test("short app switch keeps the actual source, prevents stale starts and never touches input", async () => {
	const bundle = (
		await build({
			stdin: {
				contents: `export {Player} from '${resolve(process.env.MUSIC_PLUGIN ?? ".", "player.ts")}';export {createCoordinator} from '${resolve(process.env.AUDIO_PLUGIN, "coordinator.ts")}'`,
				resolveDir: process.cwd(),
			},
			format: "iife",
			globalName: "pair",
			bundle: true,
			write: false,
			logLevel: "error",
		})
	).outputFiles[0].text;
	const browser = await chromium.launch({
		executablePath: process.env.CHROMIUM_BIN,
		args: ["--autoplay-policy=user-gesture-required"],
	});
	try {
		for (const route of ["shared", "browser"])
			for (const action of ["return", "pause", "talk", "stop", "unload", "native", "duplex", "released"]) {
				if (route === "shared" && action === "native") continue;
				const page = await browser.newPage({
					viewport: { width: 390, height: 844 },
					isMobile: true,
					hasTouch: true,
				});
				page.on("pageerror", (e) => console.log(e.message));
				await page.route("**/*", (r) =>
					r.request().url() === "https://test.invalid/"
						? r.fulfill({ contentType: "text/html", body: "<button>Start synthetic Voice with silence</button>" })
						: r.abort(),
				);
				await page.goto("https://test.invalid/");
				await page.addScriptTag({ content: bundle });
				await page.evaluate(
					({ data, action, route }) => {
						const { Player, createCoordinator } = window.pair;
						const p = new Player();
						const coordinator = createCoordinator(() => p.receiver);
						const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
						const t = { id: "x", title: "fixture", load: async () => new Blob([bytes], { type: "audio/flac" }) };
						p.connect("owner", { tracks: [t] }, 0);
						p.configureShared("owner", true);
						const wait = (ms) => new Promise((r) => setTimeout(r, ms));
						let hidden = false;
						Object.defineProperty(document, "visibilityState", { get: () => (hidden ? "hidden" : "visible") });
						document.addEventListener("visibilitychange", p.lifecycle);
						const show = (value) => {
							hidden = !value;
							document.dispatchEvent(new Event("visibilitychange"));
						};
						let media,
							graph,
							plays = 0,
							sources = 0,
							resumes = 0,
							mic = 0;
						const audioPlay = HTMLMediaElement.prototype.play;
						HTMLMediaElement.prototype.play = function () {
							media = this;
							plays++;
							return audioPlay.call(this);
						};
						navigator.mediaDevices.getUserMedia = () => {
							mic++;
							throw Error("forbidden");
						};
						const attach = AudioContext.prototype.createMediaElementSource;
						AudioContext.prototype.createMediaElementSource = function (a) {
							graph = this;
							return attach.call(this, a);
						};
						const source = AudioContext.prototype.createBufferSource;
						AudioContext.prototype.createBufferSource = function () {
							sources++;
							return source.call(this);
						};
						p.speech.activity({ userSpeaking: false, agentSpeaking: false });
						p.configureDucking("owner", true);
						p.execute({ cmd: "replace", ids: ["x", "x"] });
						document.querySelector("button").onclick = async (e) => {
							const start = e.isTrusted ? coordinator.begin() : undefined;
							const c = new AudioContext({ sampleRate: 48000 });
							await c.resume();
							start?.attach(c);
							await wait(250);
							await p.select(0);
							await wait(130);
							if (!p.sharedPlaying && !graph) throw Error(p.error || "no graph");
							const output = route === "browser" ? graph : c;
							const resume = output.resume.bind(output);
							output.resume = () => {
								resumes++;
								return resume();
							};
							const position = () => (route === "browser" ? media.currentTime : c.currentTime);
							const session = {
								type: action === "duplex" || action === "released" ? "play-and-record" : "auto",
								state: "active",
							};
							Object.defineProperty(navigator, "audioSession", { value: session, configurable: true });
							show(false);
							if (action === "released") session.type = "auto";
							await output.suspend();
							await wait(60);
							const held = p.queueState().waitingForOutput === true;
							const before = position();
							const hiddenWakes = resumes;
							if (action === "pause" || action === "talk") p.pause(action === "talk");
							if (action === "stop") start?.cancel();
							if (action === "unload") coordinator.dispose();
							if (action === "native") media.pause();
							await wait(30);
							show(true);
							window.dispatchEvent(new Event("focus"));
							await wait(220);
							const passive =
								(route === "shared" && action === "return") || action === "duplex" || action === "released";
							if (passive) {
								if (output.state !== "suspended" || !p.queueState().waitingForOutput)
									throw Error("forced wake or dropped source");
								await resume();
								await wait(120);
							}
							window.result = {
								phase: p.phase,
								held,
								current: p.queue.current,
								resumes,
								hiddenWakes,
								sources,
								plays,
								mic,
								moved: position() > before + 0.05,
							};
							p.disconnect();
							await c.close();
							console.log("settled");
						};
					},
					{
						data: readFileSync(route === "browser" ? process.env.SILENT_LONG : process.env.SILENT_FLAC).toString(
							"base64",
						),
						action,
						route,
					},
				);
				const done = page.waitForEvent("console", { predicate: (m) => m.text() === "settled", timeout: 9000 });
				await page.tap("button");
				await done;
				const r = await page.evaluate(() => window.result);
				console.log(route, action, JSON.stringify(r));
				assert.equal(r.mic, 0);
				assert.equal(r.current, 0);
				assert.equal(r.held, true);
				assert.equal(r.plays, route === "browser" ? 2 : 1);
				assert.equal(r.sources, route === "browser" ? 0 : 1);
				assert.equal(r.hiddenWakes, 0);
				assert.equal(r.resumes, Number(route === "browser" && action === "return"));
				assert.equal(
					r.phase,
					["return", "duplex", "released"].includes(action) ? "playing" : action === "talk" ? "talking" : "paused",
				);
				if (r.phase === "playing") assert.equal(r.moved, true);
				await page.close();
			}
	} finally {
		await browser.close();
	}
});
