import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import {
	BACKGROUND_CONTEXT as context,
	SIGN_IN_STORAGE,
	until,
} from "@earendil-works/pi-roam/v1";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { SpeechKind, VoiceService } from "../../voice/contract.ts";
import { fakeSpeech } from "../../voice/test/fake-speech.ts";

async function configure(server, user, url, bearer) {
	const origin = `http://127.0.0.1:${server.port}`;
	const workspace = (await thingsStore(server.host, context)).pi;
	const { person, name } = user;
	const { token, signIn } = await server.host.root(async (c) => {
		const auth = await c.get(SignIns, {});
		return auth.issue(
			{
				person,
				name,
				kind: "browser",
				label: "CI",
				subject: person,
				provider: "test",
			},
			c,
		);
	}, context);
	const principal = { kind: "person", person, name, signIn };
	const seeded = (kind) =>
		server.host.root(async (c) => {
			const ref = await c.get(OneThing, { kind: kind.name });
			return until(ref.thing, Boolean, within("seed " + kind.name, c));
		}, context);
	await seeded(FileVaultKind);
	const thing = await seeded(SpeechKind);
	const ticket = await server.host.root(
		async (c) => {
			const service = await c.get(SpeechKind.contract, { workspace, thing });
			await service.setUrl({ url }, c);
			return service.tokenDrop({}, c);
		},
		context,
		{ principal },
	);
	const response = await fetch(origin + ticket.path, {
		method: "POST",
		body: bearer,
	});
	assert.equal(response.status, 200);
	await server.host.root(
		async (c) => {
			const service = await c.get(VoiceService, {});
			await until(service.voices, Boolean, within("local voices", c));
		},
		context,
		{ principal },
	);
	return {
		origin,
		token,
		settings: `${origin}/w/${workspace}/t/${thing}/settings`,
	};
}

export async function recorder(server, user) {
	const bearer = crypto.randomUUID();
	const speech = await fakeSpeech(bearer);
	speech.qwen = "ready";
	let browser;
	try {
		const { origin, token, settings } = await configure(
			server,
			user,
			speech.url,
			bearer,
		);
		browser = await chromium.launch({
			executablePath: process.env.CHROMIUM_BIN,
			args: [
				"--mute-audio",
				"--use-fake-device-for-media-stream",
				"--use-fake-ui-for-media-stream",
				"--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
			],
		});
		const page = await browser.newPage({
			serviceWorkers: "block",
			viewport:
				process.env.QA_HOST === "target"
					? { width: 390, height: 844 }
					: { width: 1280, height: 900 },
		});
		const errors = [];
		page.on("pageerror", (error) => errors.push(error.name));
		await page.route("**/*", (route) => {
			const req = route.request();
			if (
				new URL(req.url()).origin === origin &&
				!req.url().includes(bearer) &&
				!JSON.stringify(req.headers()).includes(bearer)
			)
				return route.continue();
			errors.push("unexpected browser request");
			return route.abort();
		});
		await page.addInitScript(() => {
			const devices = navigator.mediaDevices;
			const open = devices.getUserMedia.bind(devices);
			window.captures = [];
			devices.getUserMedia = async (request) => {
				const media = await open(request);
				window.captures.push(...media.getAudioTracks());
				return media;
			};
		});
		await page.goto(origin + "/_pi-roam/signed-in");
		await page.evaluate(
			([k, v]) => localStorage.setItem(k, v),
			[SIGN_IN_STORAGE, token],
		);
		await page.goto(settings);
		const model = page.locator('[data-voice-model="qwen"]');
		await model.waitFor();
		const add = page.locator("[data-voice-add]");
		if (!(await add.count())) await model.locator("label").first().click();
		const field = (suffix) => page.locator(`[data-voice-add-${suffix}]`);
		const start = async () => {
			await add.click();
			await field("record").click();
			const before = speech.rooms.length;
			await field("go").evaluate((el) => el.click());
			assert.equal(speech.rooms.length, before);
			await field("go").click();
			await page.waitForFunction(() =>
				document
					.querySelector("[data-voice-caption]")
					?.innerText.includes("hello there"),
			);
			assert.equal(speech.rooms.length, before + 1);
			const room = speech.rooms.at(-1);
			assert.ok(room.audioBytes > 0 && room.quiet);
			assert.equal(room.headers.id, "recorder");
			assert.match(room.headers.room, /^p2-clone-/);
			return room;
		};
		const released = () =>
			page.waitForFunction(
				() =>
					window.captures.length > 0 &&
					window.captures.every((track) => track.readyState === "ended"),
			);
		const first = await start();
		await page.keyboard.press("Escape");
		await released();
		await field("step").waitFor({ state: "hidden" });
		assert.equal(speech.made.size, 0);
		const second = await start();
		assert.notEqual(second.headers.room, first.headers.room);
		await page.waitForTimeout(6000);
		assert.ok(second.audioBytes > 160000);
		await field("go").click();
		await released();
		await page.waitForFunction(() =>
			/^heard \d+ bytes/.test(
				document.querySelector("[data-voice-add-words]")?.value,
			),
		);
		await field("words").fill("edited test transcript");
		await field("name").fill("Synthetic");
		await field("save").evaluate((el) => el.click());
		assert.equal(speech.made.size, 0);
		await field("save").click();
		await field("save").locator("output").waitFor();
		assert.equal(speech.made.size, 1);
		const [saved] = speech.made.values();
		assert.equal(saved.text, "edited test transcript");
		assert.equal(saved.name, "Synthetic");
		assert.equal(Buffer.from(saved.audio, "base64").readUInt32LE(24), 24000);
		assert.deepEqual(errors, []);
		console.log(
			"Recorder: cancellation, private preview, capture, alignment, explicit Save passed",
		);
	} finally {
		await browser?.close();
		await speech.close();
	}
}
