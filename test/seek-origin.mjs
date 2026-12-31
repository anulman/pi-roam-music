// Run from Music, with the pinned Devices checkout beside it and a provenance-capable Pi test SDK.

import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createHost, webSocketLink } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { AgentConversation, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	callsAnswer,
	owner,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import WebSocket from "ws";
import { Directory } from "../../devices/plugin.ts";
import { Origin, OriginDispatch, OriginDispatchV1, OriginV1 } from "../origin.ts";
import { untrustedAudio } from "./untrusted-audio.mjs";

const uuid = () => crypto.randomUUID();
test(
	"seek is bound to the first and sole model tool of this submission on this document and device",
	{ timeout: 60000 },
	async (t) => {
		const server = await testServer(
			{ plugins: [process.cwd(), resolve("../devices"), untrustedAudio, TEST_MODEL_PROVIDER] },
			ctx,
		);
		t.after(() => server.close(ctx));
		const by = await owner(server, ctx),
			{ pi } = await thingsStore(server.host, ctx);
		const tool = "speech_music",
			args = { cmd: "seek", direction: "forward", time: "90s" };
		const calls = [
			["wrong page", callAnswer(tool, args)],
			["wrong device", callAnswer(tool, args)],
			[
				"two calls",
				callsAnswer([
					{ tool, args },
					{ tool, args },
				]),
			],
			["nested turn", callAnswer(tool, { ...args, time: "0:99" }), callAnswer(tool, args)],
			["mixed play", callAnswer(tool, { ...args, cmd: "play" })],
			["mixed query", callAnswer(tool, { ...args, query: "Other" })],
			["forward", callAnswer(tool, args)],
			["backward", callAnswer(tool, { ...args, direction: "backward", time: "30s" })],
			["absolute", callAnswer(tool, { ...args, direction: "to", time: "2:15" })],
		];
		const script = calls.flatMap(([label, ...answers]) => [...answers, `done-${label}`]);
		const provider = await testModelProvider(server, { workspace: pi, by, script }, ctx);
		const { workspace: session } = await server.host.root(
			async (c) =>
				makeWorkspace(
					await c.get(Things, {}),
					SessionWorkspace,
					{
						workspace: pi,
						by: { kind: "person", person: by.person },
						name: "Synthetic",
						input: { model: { provider, model: "faux-1", thinking: "off" } },
					},
					c,
				),
			ctx,
		);
		const issue = await server.host.root(
			async (c) =>
				(await c.get(SignIns, {})).issue(
					{
						person: by.person,
						name: by.name,
						provider: "test",
						subject: by.person,
						label: "synthetic",
						kind: "browser",
					},
					c,
				),
			ctx,
		);
		const socket = new WebSocket(`ws://127.0.0.1:${server.port}/chord`, {
			headers: { authorization: `Bearer ${issue.token}` },
		});
		const client = createHost({});
		client.connect(webSocketLink(socket), { principal: { kind: "server" } }, ctx);
		await client.load([], ctx);
		t.after(() => socket.close());
		await client.root(async (c) => {
			const params = { session, conversation: "1" },
				page = uuid();
			const worker = await server.client({ kind: "worker", session }, ctx);
			await worker.root(async (root) => {
				const old = await root.get(OriginDispatchV1, {});
				const sender = await root.get(OriginDispatch, {});
				for (const legacy of [true, false]) {
					const page = uuid(),
						listener = uuid();
					const receiver = await c.get(legacy ? OriginV1 : Origin, { ...params, page });
					const dest = { conversation: "1", page, person: by.person, signIn: issue.signIn, nonce: uuid() };
					const pending = legacy ? receiver.listen({ listener }, c) : receiver.listenWithSeek({ listener }, c);
					// A receipt on the same connection orders this test after listener registration.
					assert.equal(await receiver.receipt({ listener, id: uuid(), ok: true }, c), false);
					if (legacy)
						assert.equal(await sender.seek({ ...dest, action: { seek: "to", seconds: 4 } }, root), false);
					const send = (legacy ? sender : old).send({ ...dest, action: "pause" }, root);
					const offer = await Promise.race([pending, sleep(4000, null, { ref: false })]);
					assert.equal(offer?.action, "pause");
					assert.equal(offer.nonce, dest.nonce);
					assert(await receiver.receipt({ listener, id: offer.id, ok: true }, c));
					assert(await send);
				}
			}, ctx);
			const route = await c.get(Origin, { ...params, page });
			const directory = await c.get(Directory, { session, tabId: uuid() });
			const { token } = await directory.attach({ deviceId: uuid(), name: "Synthetic" }, c);
			const conversation = await c.get(AgentConversation, params);
			const offers = [];
			const ids = [token, page];
			let listener = uuid();
			const listen = () =>
				route.listenWithSeek({ listener }, c).then((value) => {
					if (value) offers.push(value);
					return value;
				});
			let pending = listen();
			const expected = {
				forward: { seek: "forward", seconds: 90 },
				backward: { seek: "backward", seconds: 30 },
				absolute: { seek: "to", seconds: 135 },
			};
			for (const [label] of calls) {
				const nonce = uuid();
				ids.push(nonce);
				const hint = {
					page: label === "wrong page" ? uuid() : page,
					nonce,
					attachment: label === "wrong device" ? uuid() : token,
				};
				const parts = [
					label === "absolute"
						? "Jump to 2:15"
						: label === "backward"
							? "Go back 30 seconds"
							: "Skip forward a minute and a half",
				];
				await conversation.submit(
					{
						parts,
						requestId: uuid(),
						whenBusy: "steer",
						provenance: [
							{ plugin: "music", hint: JSON.stringify(hint) },
							{ plugin: "devices", hint: JSON.stringify(token) },
						],
					},
					c,
				);
				if (expected[label]) {
					const offer = await Promise.race([pending, sleep(5000, null, { ref: false })]);
					assert.equal(offer?.nonce, nonce, label);
					assert.deepEqual(offer.action, expected[label]);
					ids.push(listener, offer.id);
					const ack = { listener, id: offer.id, ok: true };
					assert(!(await route.receipt({ ...ack, listener: uuid() }, c)));
					assert(await route.receipt(ack, c));
					assert(!(await route.receipt(ack, c)));
					listener = uuid();
					if (label !== "absolute") pending = listen();
				}
				for (let i = 0; ; i++) {
					const result = await server.host.root(
						async (root) => (await root.get(SessionControl, { session })).answer({ entries: 80 }, root),
						ctx,
					);
					if (result.state === "idle" && result.answers.at(-1)?.text === `done-${label}`) break;
					assert(i < 200, label);
					await sleep(30);
				}
				if (!expected[label]) assert.equal(offers.length, 0, label);
			}
			assert.equal(offers.length, 3);
			const entries = JSON.stringify((await conversation.entries({ limit: 100 }, c)).items);
			for (const id of ids) assert(!entries.includes(id));
		}, ctx);
	},
);
