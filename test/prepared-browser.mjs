import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";

test("opt-in before restore, delayed command after gesture, 15 synthetic FLAC entries, source reuse and ducking", async () => {
	const music = resolve(process.env.MUSIC_PLUGIN ?? ".", "player.ts");
	const engine = resolve(process.env.AUDIO_PLUGIN, "coordinator.ts");
	const code = (
		await build({
			stdin: {
				contents: `export {Player} from '${music}';export {createCoordinator} from '${engine}'`,
				resolveDir: process.cwd(),
			},
			write: false,
			format: "iife",
			globalName: "pair",
			bundle: true,
			logLevel: "error",
		})
	).outputFiles[0].text;
	const browser = await chromium.launch({
		executablePath: process.env.CHROMIUM_BIN,
		args: ["--autoplay-policy=user-gesture-required"],
	});
	try {
		await Promise.all(
			["shared", "long", "off", "cancel", "interrupted"].map(async (mode) => {
				const page = await browser.newPage({
					viewport: { width: 390, height: 844 },
					isMobile: true,
					hasTouch: true,
				});
				await page.route("**/*", (r) =>
					r.request().url() === "https://test.invalid/"
						? r.fulfill({ contentType: "text/html", body: "<button>Start Voice test with silence</button>" })
						: r.abort(),
				);
				await page.goto("https://test.invalid/");
				await page.addScriptTag({ content: code });
				await page.evaluate(
					({ mode, data }) => {
						const { Player, createCoordinator } = window.pair;
						const p = new Player();
						window.p = p;
						const task = new AbortController();
						const coordinator = createCoordinator(() => p.receiver);
						const m = { players: 0, loads: 0, starts: 0, primed: false, same: false };
						window.stats = m;
						let first;
						const play = HTMLMediaElement.prototype.play;
						HTMLMediaElement.prototype.play = function () {
							m.starts++;
							if (!first) {
								first = this;
								m.primed = navigator.userActivation.isActive;
							} else m.same = first === this;
							return play.call(this);
						};
						navigator.mediaDevices.getUserMedia = () => {
							throw Error("forbidden");
						};
						window.Audio = class extends Audio {
							constructor() {
								super();
								m.players++;
								window.last = this;
							}
						};
						p.speech.activity({ userSpeaking: false, agentSpeaking: false });
						const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
						const tracks = Array.from({ length: 15 }, (_, i) => ({
							id: `t${i}`,
							title: "fixture",
							type: "flac",
							load: async () => {
								m.loads++;
								return new Blob([bytes], { type: "audio/flac" });
							},
						}));
						p.configureShared("me", mode !== "off");
						p.beginRestore("me", task.signal);
						document.querySelector("button").onclick = async (e) => {
							const startup = e.isTrusted ? coordinator.begin() : undefined;
							const c = new AudioContext({ sampleRate: 48000 });
							window.context = c;
							await c.resume();
							if (mode === "cancel") startup?.cancel();
							else startup?.attach(c);
							p.connect(
								"me",
								{ remembered: true, name: "fixture", tracks },
								0,
								{ write: async () => true },
								task.signal,
							);
							p.cancelRestore(task.signal);
							p.configureDucking("me", true);
							m.connected = true;
							setTimeout(() => {
								m.before = { ...m, paused: window.last?.paused };
							}, 2000);
							setTimeout(async () => {
								if (mode === "interrupted") await c.suspend();
								m.active = navigator.userActivation.isActive;
								const cmd = (c) => JSON.parse(window.p.control(c));
								const { entries } = cmd({ cmd: "search", search: { text: "fixture", limit: 15 } });
								const { revision } = cmd({ cmd: "replace", ids: entries.map((t) => t.id) });
								cmd({ cmd: "start", position: 0, revision });
								m.sent = true;
								setTimeout(() => console.log("settled"), 440);
							}, 6250);
						};
					},
					{
						mode,
						data: readFileSync(mode === "shared" ? process.env.SILENT_FLAC : process.env.SILENT_LONG).toString(
							"base64",
						),
					},
				);
				const done = page.waitForEvent("console", { predicate: (m) => m.text() === "settled", timeout: 16000 });
				await page.tap("button");
				await done;
				const result = await page.evaluate(() => ({
					...window.stats,
					...window.p.queueState(),
					advanced: window.last?.currentTime > 0,
					shared: window.p.sharedPlaying,
					reason: window.p.error,
				}));
				console.log(mode, result.phase, result.shared, result.same, result.reason);
				const before = result.before;
				assert.equal(before.loads, 0);
				assert.equal(before.starts, mode === "off" ? 0 : 1);
				if (mode !== "off") assert.ok(before.primed && before.paused);
				assert.equal(result.active, false);
				assert.equal(result.total, 15);
				assert.equal(result.current, 0);
				if (mode === "shared") {
					assert.equal(result.shared, true);
					assert.equal(result.starts, 1);
				} else if (mode === "long") {
					assert.ok(result.same && result.advanced);
					assert.equal(result.phase, "playing");
					assert.equal(result.players, 1);
					assert.equal(result.starts, 2);
					await page.evaluate(() => window.p.configureShared("me", false));
					assert.equal(await page.evaluate(() => window.p.phase), "paused");
				} else {
					assert.equal(result.phase, "paused");
					assert.equal(result.needsTap, true);
					if (mode === "interrupted") assert.equal(result.starts, 1);
				}
				await page.evaluate(async () => {
					window.p.disconnect();
					await window.context.close();
				});
				await page.close();
			}),
		);
	} finally {
		await browser.close();
	}
});
