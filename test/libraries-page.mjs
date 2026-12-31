import assert from "node:assert/strict";
import { copyFile, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as ctx, SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { ControlPlugins } from "@earendil-works/pi-roam/v1/control";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import {
	Browser,
	openPage,
	owner,
	PHONE,
	person,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { LibraryVault } from "../library-vault.ts";

async function installMirrors({ server, as }) {
	assert.equal(process.env.GIT_ALLOW_PROTOCOL, "file");
	const admin = await server.client(as, ctx);
	for (const [name, pin] of [
		["audio", process.env.AUDIO_TEST_PIN],
		["music", process.env.MUSIC_TEST_PIN],
	]) {
		assert.match(pin, /^[a-f0-9]{40}$/);
		const url = `https://github.com/anulman/pi-roam-${name}`;
		const lookup = await admin.root(
			async (c) => (await c.get(ControlPlugins, {})).lookUp({ source: `${url}@${pin}` }, c),
			ctx,
		);
		assert.equal(lookup.kind, "ready", lookup.why ?? lookup.reason);
		assert.deepEqual(lookup.artifact, { kind: "git", url, ref: { kind: "commit" }, commit: pin });
		const result = await admin.root(
			async (c) => (await c.get(ControlPlugins, {})).install({ ticket: lookup.ticket, turnOn: lookup.offered }, c),
			ctx,
		);
		assert.equal(result.kind, "installed", result.why);
		assert.equal(result.restartNeeded, false);
	}
}

const viewport = { ...PHONE, width: 320 };
const settings = "/?modal=pi.chrome.me/music";
const card = `document.querySelector('[data-library]')`;
const browse = `document.querySelector('[data-library-browser]')`;
const ready = `document.querySelector('[data-libraries] [data-person]')`;
const q = JSON.stringify;

function silence() {
	const data = Buffer.alloc(48000 * 2 * 10 + 44);
	data.write("RIFF");
	data.writeUInt32LE(data.length - 8, 4);
	data.write("WAVEfmt ", 8);
	data.writeUInt32LE(16, 16);
	data.writeUInt16LE(1, 20);
	data.writeUInt16LE(1, 22);
	data.writeUInt32LE(48000, 24);
	data.writeUInt32LE(96000, 28);
	data.writeUInt16LE(2, 32);
	data.writeUInt16LE(16, 34);
	data.write("data", 36);
	data.writeUInt32LE(data.length - 44, 40);
	return data;
}
async function expect(b, expr) {
	for (let i = 0; i < 150; i++) {
		if (await b.evaluate(`Boolean(${expr})`)) return;
		await delay(100);
	}
	assert.fail(`Expected ${expr}. ${await b.evaluate("document.body.innerText.slice(-1000)")}`);
}
async function press(b, name) {
	const button = `Array.from(document.querySelectorAll('[data-libraries] button, [data-library-browser] button')).find(e=>!e.disabled && (e.ariaLabel || e.textContent).trim()===${q(name)})`;
	await expect(b, button);
	await b.evaluate(`(${button}).setAttribute('data-test-press','')`);
	await b.evaluate(`document.querySelector('[data-test-press]').scrollIntoView({block:'center'})`);
	await expect(
		b,
		`(()=>{const e=document.querySelector('[data-test-press]');const r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()`,
	);
	await b.click("[data-test-press]");
	await b.evaluate(`document.querySelector('[data-test-press]')?.removeAttribute('data-test-press')`);
}
async function set(b, selector, value) {
	await expect(b, `document.querySelector(${q(selector)})`);
	await b.evaluate(
		`(()=>{const e=document.querySelector(${q(selector)});Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,${q(value)});e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}))})()`,
	);
}
async function signIn(page, b, { person, name }) {
	const { token } = await page.server.host.root(
		async (c) =>
			(await c.get(SignIns, {})).issue(
				{ person, name, provider: "test", subject: person, label: "library test", kind: "browser" },
				c,
			),
		ctx,
	);
	await b.open(`${page.origin}/_pi-roam/signed-in`);
	await b.call("Network.setBypassServiceWorker", { bypass: true });
	await b.size(viewport);
	await b.evaluate(`localStorage.setItem(${q(SIGN_IN_STORAGE)},${q(token)})`);
	await b.open(page.origin + settings);
	await expect(
		b,
		`${ready}?.textContent.includes(${q(person)})&&document.querySelector('[data-libraries]').innerText.includes('Add library')`,
	);
	return token;
}
async function choose(b, path, label) {
	const picker = "[data-libraries] input[type=file]";
	await expect(b, `document.querySelector(${q(picker)})`);
	const { root } = await b.call("DOM.getDocument");
	const { nodeId } = await b.call("DOM.querySelector", { nodeId: root.nodeId, selector: picker });
	await b.call("DOM.setFileInputFiles", { nodeId, files: [path] });
	await expect(b, `document.querySelector('[data-libraries] input[type=checkbox]:enabled')`);
	if (process.env.PROBE_LINK)
		console.log("symlink exposed in picker:", (await b.text("[data-libraries] pre")).includes("symlink.wav"));
	await b.click("[data-libraries] input[type=checkbox]");
	await press(b, label);
}
async function fits(b) {
	assert.equal(
		await b.evaluate(
			`Array.from(document.querySelectorAll('[data-libraries], [data-library], [data-library-browser]')).every(e=>e.scrollWidth<=e.clientWidth+1 && e.getBoundingClientRect().right<=innerWidth+1)`,
		),
		true,
	);
}

test(
	"named library: exact grants, private playback, revoke mid-read, reconnect, disconnect",
	{ timeout: 210000 },
	async (t) => {
		const path = await mkdtemp(join(tmpdir(), "private-root-"));
		t.after(() => rm(path, { recursive: true, force: true }));
		await writeFile(join(path, "Secret silence.wav"), silence());
		await writeFile(join(path, "Other.wav"), silence());
		if (process.env.MUSIC_TEST_COMPRESSED) {
			for (const name of ["cbr-large.mp3", "aac-large.m4a"])
				await copyFile(join(process.env.MUSIC_TEST_COMPRESSED, name), join(path, name));
		}
		if (process.env.PROBE_LINK) {
			const adjacent = await mkdtemp(join(tmpdir(), "other-folder-"));
			t.after(() => rm(adjacent, { recursive: true, force: true }));
			await writeFile(join(adjacent, "Other-folder.wav"), silence());
			await symlink(join(adjacent, "Other-folder.wav"), join(path, "symlink.wav"));
		}
		const cloud = stubProvider(t);
		assert.equal(process.env.GIT_ALLOW_PROTOCOL, "file");
		assert.ok(process.env.AUDIO_TEST_PIN && process.env.MUSIC_TEST_PIN);
		const page = await openPage(
			{
				plugins: [TEST_MODEL_PROVIDER],
				as: owner,
				viewport,
				ownServer: "live ACLs across distinct browser profiles",
			},
			ctx,
		);
		const { server, browser: host } = page;
		const browsers = [];
		try {
			await installMirrors(page);
			console.log("Admitted offline pair");
			const vault = await server.host.get(OneThing, { kind: LibraryVault.name }, ctx);
			try {
				for (let i = 0; i < 50 && !vault.thing.value; i++) await delay(100);
				assert.ok(vault.thing.value, `Missing ${LibraryVault.name}`);
			} finally {
				vault.release();
			}
			const { pi } = await thingsStore(server.host, ctx);
			await testModelProvider(server, { workspace: pi, by: page.as, script: ["done"] }, ctx);
			const listener = await person(server, { name: "Lee", in: [pi], role: "viewer" }, ctx);
			const other = await person(server, { name: "Lee", in: [pi] }, ctx);
			await page.open(settings);
			await expect(host, ready);
			await press(host, "Add library");
			await set(host, "[data-libraries] input", "Family archive");
			await set(host, "[data-libraries] select", "local");
			await host.evaluate(
				`(()=>{const slice=File.prototype.slice; window.reads=[];File.prototype.slice=function(a,b,...args){window.reads.push([this.name,a,b]);return slice.call(this,a,b,...args)}})()`,
			);
			await choose(host, path, "Serve folder");
			await expect(host, `${card}?.innerText.includes('Private')`);
			const guest = await Browser.start();
			browsers.push(guest);
			const token = await signIn(page, guest, listener);
			assert.doesNotMatch(await guest.text("[data-libraries]"), /Family archive/);
			const grant = async () => {
				await set(host, "[data-recipient]", listener.person);
				await press(host, "Share library");
				await expect(guest, `${card}?.innerText.includes('Family archive')`);
			};
			await grant();
			await fits(host);
			assert.doesNotMatch(await guest.text("[data-library]"), /Manage|Disconnect|Revoke|private-root/);
			const denied = await Browser.start();
			browsers.push(denied);
			const otherToken = await signIn(page, denied, other);
			assert.doesNotMatch(await denied.text("[data-libraries]"), /Family archive|Secret silence/);
			const second = await Browser.start();
			browsers.push(second);
			const otherDevice = await signIn(page, second, listener);
			await expect(second, `${card}?.innerText.includes('Family archive')`);
			await press(second, "Open library");
			await expect(second, `${browse}?.innerText.includes('Secret silence')`);
			await press(guest, "Open library");
			await expect(guest, `${browse}?.innerText.includes('Other')`);
			assert.deepEqual(await host.evaluate("window.reads"), []);
			if (process.env.MUSIC_TEST_COMPRESSED && process.env.EXPECT_UNSUPPORTED) {
				for (const label of ["cbr-large", "aac-large"])
					await expect(guest, `document.querySelector('[aria-label="Play ${label}"]')?.disabled`);
				console.log("Old Audio rejects compressed playback");
			}
			await set(guest, "[data-library-browser] input", "SECRET");
			await expect(guest, `${browse}?.innerText.includes('Secret silence')&&!${browse}.innerText.includes('Other')`);
			await fits(guest);
			await guest.evaluate(
				`(()=>{const real=window.fetch,play=HTMLMediaElement.prototype.play;HTMLMediaElement.prototype.play=function(){window.media=this;return play.call(this)};window.fetch=async(...args)=>{const r=await real(...args);if(r.url.includes('/x/anulman.music/library/')&&r.ok)window.recording=r.url;return r}})()`,
			);
			await press(guest, "Play Secret silence");
			await expect(guest, "window.recording && window.media?.currentTime > 0.1");
			console.log("WAV advancing");
			const url = await guest.evaluate("window.recording");
			assert.equal(new URL(url).origin, page.origin);
			assert.doesNotMatch(url, /Secret|private-root/);
			const read = (token) =>
				fetch(url, {
					headers: { authorization: `Bearer ${token}`, range: "bytes=0-43" },
					redirect: "error",
					signal: AbortSignal.timeout(20000),
				});
			const ok = await read(token);
			assert.equal(ok.status, 206);
			assert.deepEqual(Buffer.from(await ok.arrayBuffer()), silence().subarray(0, 44));
			assert.equal((await read(otherToken)).status, 403);
			assert.equal((await read(otherDevice)).status, 403);
			await host.evaluate(
				`(()=>{const read=Blob.prototype.arrayBuffer;Blob.prototype.arrayBuffer=async function(){if(this.size===44)await new Promise(done=>window.unblock=done);return read.call(this)}})()`,
			);
			const pending = read(token);
			await expect(host, "window.unblock");
			await press(host, "Revoke");
			await expect(guest, `!${card}&&!${browse}`);
			await expect(guest, "window.media.paused");
			await expect(second, `!${card}&&!${browse}`);
			await host.evaluate("window.unblock()");
			console.log("Revoked with pending read");
			assert.equal((await pending).ok, false);
			assert.equal((await read(token)).ok, false);
			assert.doesNotMatch(await guest.text("body"), /Family archive|Secret silence/);
			await grant();
			assert.equal((await read(token)).ok, false);
			await host.open("about:blank");
			await expect(guest, `${card}?.innerText.includes('Offline')`);
			await page.open(settings);
			await host.evaluate(
				`(()=>{const slice=File.prototype.slice; window.reads=[];File.prototype.slice=function(a,b,...args){window.reads.push([this.name,a,b]);return slice.call(this,a,b,...args)}})()`,
			);
			await press(host, "Manage access");
			await choose(host, path, "Reconnect folder");
			await expect(guest, `${card}?.innerText.includes('Online')`);
			if (process.env.MUSIC_TEST_COMPRESSED && !process.env.EXPECT_UNSUPPORTED) {
				await press(guest, "Open library");
				for (const [title, min, max] of [
					["cbr-large", 2230, 2250],
					["aac-large", 2010, 2030],
				]) {
					await guest.evaluate("window.recording=undefined");
					await press(guest, `Play ${title}`);
					await expect(
						guest,
						`window.recording && window.media?.currentTime>0.15 && !window.media.paused && window.media.duration>${min} && window.media.duration<${max}`,
					);
					const info = await guest.evaluate("[window.media.duration,window.media.currentTime]");
					const now = info[1];
					await expect(guest, `window.media.currentTime>${now}+0.15`);
					console.log("Advancing compressed playback", title, info);
				}
			}
			await press(host, "Disconnect library");
			await press(host, "Disconnect for everyone");
			await expect(guest, `!${card}`);
			await expect(host, `!${card}`);
			const reads = await host.evaluate("window.reads");
			for (const [, a, b] of reads) assert.ok(b > a && b - a <= 262144);
			const total = reads.reduce((n, [, a, b]) => n + b - a, 0);
			assert.ok(total < 32 * 1024 * 1024);
			console.log("Reconnected and removed", reads.length, total);
			await cloudTrial(host, guest, denied, grant, cloud);
			// Both published plugins contribute optional diagnostics even without PlugDebug installed.
			assert.deepEqual(
				server.errors.filter(
					({ error }) => error?.kind !== "registry_undeclared" || error.registry !== "anulman.debug.catalog",
				),
				[],
			);
		} catch (e) {
			for (const b of [host, ...browsers]) console.log((await b.text("body")).slice(-1400), b.errors.slice(-3));
			console.log(
				"Server errors:",
				server.errors.map((e) => JSON.stringify(e, (_k, v) => (v instanceof Error ? v.message : v)).slice(0, 480)),
			);
			if (!browsers.length) {
				const store = await thingsStore(server.host, ctx);
				console.log(
					"seed",
					(await store.placesIn(store.pi, ctx)).filter((p) => /music|vault/i.test(p.kind)),
				);
			}
			throw e;
		} finally {
			for (const b of browsers) await b.close();
			await page.close(ctx);
		}
	},
);

function stubProvider(t) {
	const live = globalThis.fetch;
	const track = {
		".tag": "file",
		name: "Cloud test.wav",
		id: "id:track",
		rev: "abcdef123",
		path_lower: "/hidden/secret/cloud test.wav",
		size: silence().length,
	};
	const state = { tokens: 0, refreshes: 0, downloads: 0 };
	t.mock.method(globalThis, "fetch", async (arg, init) => {
		const url = new URL(arg?.url ?? arg);
		if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return live(arg, init);
		const headers = new Headers(init?.headers);
		if (url.href === "https://api.dropboxapi.com/oauth2/token") {
			const params = new URLSearchParams(init.body);
			if (params.has("code")) {
				assert.equal(params.get("code"), "TEST_CODE");
				state.tokens++;
			} else {
				assert.equal(params.get("refresh_token"), "TEST_REFRESH");
				state.refreshes++;
			}
			return Response.json({
				scope: "files.metadata.read files.content.read",
				token_type: "bearer",
				access_token: "TEST_ACCESS",
				refresh_token: "TEST_REFRESH",
				expires_in: 3600,
			});
		}
		assert.equal(headers.get("authorization"), "Bearer TEST_ACCESS");
		if (url.href === "https://api.dropboxapi.com/2/files/get_metadata") {
			assert.equal(JSON.parse(init.body).path, "/hidden/secret");
			return Response.json({ ".tag": "folder", id: "id:folder", path_lower: "/hidden/secret" });
		}
		if (url.href === "https://api.dropboxapi.com/2/files/list_folder") {
			assert.equal(JSON.parse(init.body).path, "id:folder");
			return Response.json({ entries: [track], has_more: false });
		}
		assert.equal(url.href, "https://content.dropboxapi.com/2/files/download");
		assert.equal(JSON.parse(headers.get("dropbox-api-arg")).path, track.path_lower);
		const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(headers.get("range"));
		assert.ok(+b - +a < 262144);
		state.downloads++;
		return new Response(silence().subarray(+a, +b + 1), {
			status: 206,
			headers: { "Content-Range": `bytes ${a}-${b}/${track.size}`, "Dropbox-API-Result": JSON.stringify(track) },
		});
	});
	return state;
}
async function cloudTrial(host, guest, denied, grant, cloud) {
	await press(host, "Add library");
	await set(host, "[data-libraries] input", "Family archive");
	await set(host, "[data-libraries] select", "dropbox");
	const form = '[aria-label="Connect Dropbox library"]';
	await set(host, `${form} input`, "synthetic");
	await set(host, `${form} input[placeholder]`, "/hidden/secret");
	await press(host, "Continue with Dropbox");
	await set(host, `${form} input[type=password]`, "TEST_CODE");
	await host.click(`${form} input[type=checkbox]`);
	await press(host, "Connect privately");
	await expect(host, `${card}?.innerText.includes('Private')`);
	await grant();
	await host.open("about:blank");
	await press(guest, "Open library");
	await expect(guest, `${browse}?.innerText.includes('Cloud test')`);
	await guest.evaluate("window.media=undefined");
	await press(guest, "Play Cloud test");
	await expect(guest, "window.media?.currentTime > 0.1");
	assert.equal(cloud.tokens, 1);
	assert.ok(cloud.refreshes >= 1);
	assert.ok(cloud.downloads > 0);
	assert.doesNotMatch(await guest.text("body"), /hidden|TEST_|synthetic/);
	assert.doesNotMatch(await denied.text("body"), /Family archive|Cloud test|hidden|TEST_/);
	console.log("Synthetic vault and Dropbox playback", cloud);
}
