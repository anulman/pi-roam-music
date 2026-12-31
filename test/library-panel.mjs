// Isolated component test in the Roam source workspace: node --test test/library-panel.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import { act, createElement as h } from "react";

const page = new JSDOM("<main></main>");
globalThis.window = page.window;
globalThis.document = window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = await import("react-dom/client");
const mocks = new Map([
	["./library-web.tsx", "export const useLibraries=()=>globalThis.directory;"],
	["./library-local-web.tsx", 'export const LocalSetup=({name,guard})=>"Local: "+name+" "+(guard??"");'],
	["./library-cloud-web.tsx", 'export const CloudSetup=({name})=>"Cloud: "+name;'],
	["./player.module.css", "export default {};"],
]);
const hooks = registerHooks({
	resolve(specifier, ctx, next) {
		if (mocks.has(specifier))
			return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(mocks.get(specifier))}` };
		return next(specifier, ctx);
	},
	load(url, ctx, next) {
		if (!url.endsWith("/library-panel.tsx")) return next(url, ctx);
		const { code } = transformSync(readFileSync(new URL(url), "utf8"), { loader: "tsx", jsx: "automatic" });
		return { shortCircuit: true, format: "module", source: code };
	},
});
const { Libraries, Browse } = await import("../library-panel.tsx");
hooks.deregister();
const root = createRoot(document.querySelector("main"));
const render = (component) => act(() => root.render(component));
const find = (selector) => document.querySelector(selector);
const button = (text) =>
	Array.from(document.querySelectorAll("button")).find(
		(b) => (b.getAttribute("aria-label") ?? b.textContent) === text,
	);
const click = (text) => act(async () => button(text).click());
const set = (selector, value) =>
	act(() => {
		const el = find(selector);
		Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, value);
		el.dispatchEvent(new window.Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
	});
const item = {
	owner: "owner",
	grants: ["first"],
	id: "a",
	kind: "local",
	name: "Example",
	guard: "old",
	epoch: "one",
	online: true,
};
const libraries = (person, player = {}) => render(h(Libraries, { person, key: person, player, stopRestore() {} }));

test("explicit source setup, exact identities, guarded reconnect, two-step disconnect", async () => {
	const calls = [];
	globalThis.directory = {
		ready: true,
		libraries: [item],
		grant: async (...args) => !!calls.push(args),
		remove: async (id) => !!calls.push([id]),
	};
	await libraries("owner");
	await click("Add library");
	await set("select", "local");
	await set("input", "private/new");
	assert.doesNotMatch(document.body.textContent, /Local:/);
	await set("input", "New");
	assert.match(document.body.textContent, /Local: New/);
	await set("select", "dropbox");
	assert.match(document.body.textContent, /Cloud: New/);
	await click("Cancel setup");
	await click("Manage access");
	for (const id of ["owner", "first", "bad\u202e"]) {
		await set("[data-recipient]", id);
		assert.equal(button("Share library"), undefined);
	}
	await set("[data-recipient]", "second");
	assert.deepEqual(calls, []);
	await click("Share library");
	await click("Revoke");
	await click("Disconnect library");
	assert.deepEqual(calls, [
		["a", "second", true],
		["a", "first", false],
	]);
	directory.libraries = [{ ...item, guard: "new", online: false }];
	await libraries("owner");
	assert.match(document.body.textContent, /Local: Example new/);
	assert.equal(button("Disconnect for everyone"), undefined);
	assert.ok(button("Open library").disabled);
	await click("Disconnect library");
	await click("Disconnect for everyone");
	assert.deepEqual(calls.at(-1), ["a"]);
});

test("no owner controls for recipients; late open disposed after revocation", async () => {
	const pending = Promise.withResolvers();
	let disposed = false,
		connected = false;
	const player = {
		connect() {
			connected = true;
		},
	};
	globalThis.directory = { ready: true, libraries: [{ ...item, grants: undefined }], open: () => pending.promise };
	await libraries("first", player);
	assert.equal(button("Manage access"), undefined);
	await click("Open library");
	directory.libraries = [];
	await libraries("first", player);
	await act(async () =>
		pending.resolve({
			dispose() {
				disposed = true;
			},
		}),
	);
	assert.equal(connected, false);
	assert.equal(disposed, true);
	assert.doesNotMatch(document.body.textContent, /Example/);
});

test("bounded results, local title search, play and queue exact track; reject stale selection", async () => {
	const tracks = Array.from({ length: 22 }, (_, i) => ({ id: String(i), title: `Tést ${i}` }));
	const library = { tracks };
	const calls = [];
	const player = {
		available: true,
		playable: () => true,
		library,
		queue: { revision: 1, entries: [] },
		playLibrary: async (track) => !!calls.push(track),
		execute: (cmd) => {
			calls.push(cmd);
			return {};
		},
	};
	await render(h(Browse, { player, library }));
	assert.equal(document.querySelectorAll('[aria-label^="Play "]').length, 20);
	await click("Next page");
	await set("input", "test 12");
	await click("Play Tést 12");
	await click("Queue Tést 12");
	player.library = undefined;
	await click("Play Tést 12");
	assert.deepEqual(calls, [tracks[12], { cmd: "append", ids: ["12"], revision: 1 }]);
});
