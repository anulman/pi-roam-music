import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "../../audio/test/driver-fixture.mjs";
import { route } from "../../audio/route.ts";
import { VoiceEngine } from "../../voice/voice/engine.ts";
import { prefix } from "../../voice/voice/room-proof.ts";

function fixture(t) {
	const browser = setup();
	t.after(() => browser.grant.abort());
	const track = Object.assign(new EventTarget(), {
		enabled: true,
		readyState: "live",
		muted: false,
		stop() {
			this.readyState = "ended";
		},
		getSettings() {
			return {};
		},
		async applyConstraints() {},
	});
	const media = Object.assign(new EventTarget(), {
		async enumerateDevices() {
			return [];
		},
		async getUserMedia() {
			events.capture++;
			return { getAudioTracks: () => [track], getTracks: () => [track] };
		},
	});
	Object.assign(navigator, { mediaDevices: media });
	const events = { capture: 0, input: 0, output: 0 };
	const audioNode = () => ({
		connect() {},
		disconnect() {},
		frequency: {},
		Q: {},
		threshold: {},
		ratio: {},
		knee: {},
		gain: {},
		attack: {},
		release: {},
	});
	class Clock extends EventTarget {
		state = "running";
		sampleRate = 48000;
		currentTime = 1;
		destination = {};
		createGain = audioNode;
		createMediaStreamSource = audioNode;
		createBiquadFilter = audioNode;
		createAnalyser = audioNode;
		createDynamicsCompressor = audioNode;
		createScriptProcessor() {
			const node = audioNode();
			events.processor ??= node;
			return node;
		}
		createBufferSource() {
			return {
				...audioNode(),
				start(when) {
					if (when) events.output++;
				},
			};
		}
		createBuffer(_, length) {
			return { length, duration: length / 24000, getChannelData: () => new Float32Array(length) };
		}
		async close() {
			this.state = "closed";
		}
	}
	class Speech {
		static OPEN = 1;
		static CLOSED = 3;
		readyState = Speech.OPEN;
		constructor() {
			events.socket = this;
		}
		send(frame) {
			if (frame instanceof Int16Array) events.input++;
		}
		close() {
			this.readyState = Speech.CLOSED;
		}
		receive(data) {
			this.onmessage({ data });
		}
	}
	Object.assign(globalThis, {
		WebSocket: Speech,
		AudioContext: Clock,
		requestAnimationFrame: () => 1,
		cancelAnimationFrame() {},
		addEventListener: window.addEventListener.bind(window),
		removeEventListener: window.removeEventListener.bind(window),
		location: { origin: "https://example.invalid" },
	});
	return events;
}
for (const end of ["return", "mute", "stop", "revoke", "withdraw", "deny", "stall"])
	test(`live Voice during page outage: ${end}`, async (t) => {
		const events = fixture(t);
		const key = {};
		const ports = route(
			key,
			undefined,
			() => true,
			undefined,
			() => ports.close(),
		);
		t.after(ports.close);
		const engine = new VoiceEngine(
			{ address: async () => "/speech" },
			() => undefined,
			() => ({ speed: 1, voice: "" }),
			() => {},
			() => true,
		);
		t.after(() => engine.stop());
		engine.setOutputParticipant(ports.provider.provider(key));
		await engine.start({ duplex: true, trusted: true });
		await Promise.resolve();
		const room = events.socket;
		const owner = { id: "owner", role: "owner", connections: 1 };
		room.receive(
			JSON.stringify({ type: "welcome", room: "test", you: { ...owner, connectionId: "one" }, members: [owner] }),
		);
		room.receive(prefix + "ready");
		const process = events.processor.onaudioprocess;
		const speak = () =>
			process({ inputBuffer: { sampleRate: 48000, getChannelData: () => new Float32Array(1024).fill(0.04) } });
		t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10000 });
		room.receive(JSON.stringify({ type: "speech_start" }));
		assert(ports.hold());
		t.mock.timers.tick(120000);
		assert(engine.running && engine.outputReady);
		speak();
		assert.equal(events.input, 1);
		room.receive(JSON.stringify({ type: "final", text: "First.", ms: 1 }));
		assert.equal(engine.waiting, 1);
		room.receive(JSON.stringify({ type: "tts_start", id: "id", sampleRate: 22050 }));
		room.receive(new Uint8Array([1, 2, 105, 100, 0, 64, 0, 0]).buffer);
		assert.equal(events.output, 1);
		if (end === "stop") engine.stop();
		if (end === "mute") engine.setMuted(true);
		if (end === "withdraw") ports.close();
		if (end === "deny") room.onclose({ code: 1008, reason: "" });
		if (end === "stall") {
			t.mock.timers.tick(60000);
			assert(engine.audioBlocked);
		}
		await ports.reconnect(async () => end !== "revoke");
		assert.equal(events.socket, room);
		assert.equal(events.capture, 1);
		assert.equal(engine.running, ["mute", "stall", "return"].includes(end));
		if (engine.running) assert.equal(engine.waiting, 1);
		if (!engine.running || end === "mute") {
			speak();
			assert.equal(events.input, 1);
		}
	});
