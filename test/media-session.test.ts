import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { MusicSession } from "../media-session.ts";
import { PreparedAudio } from "../prepared.ts";

function fixture(t: TestContext) {
	const handlers = new Map<MediaSessionAction, MediaSessionActionHandler>();
	const events: unknown[][] = [];
	const action = (...args: unknown[]) => {
		events.push(args);
	};
	const session = {
		metadata: null as MediaMetadataInit | null,
		playbackState: "none",
		position: undefined as MediaPositionState | undefined,
		setPositionState(value?: MediaPositionState) {
			this.position = value;
		},
		setActionHandler(name: MediaSessionAction, callback: MediaSessionActionHandler | null) {
			if (callback) handlers.set(name, callback);
			else handlers.delete(name);
		},
	};
	const replace = (name: string, value: unknown) => {
		const original = Object.getOwnPropertyDescriptor(globalThis, name);
		Object.defineProperty(globalThis, name, { configurable: true, value });
		t.after(() => {
			if (original) Object.defineProperty(globalThis, name, original);
			else Reflect.deleteProperty(globalThis, name);
		});
	};
	replace("navigator", { mediaSession: session });
	replace(
		"MediaMetadata",
		class {
			constructor(data: MediaMetadataInit) {
				Object.assign(this, data);
			}
		},
	);
	const snapshot = {
		key: {},
		playing: true,
		title: "Fixture",
		artist: "Creator",
		album: "Record",
		position: 3,
		duration: 25,
		seekable: true,
	};
	const fire = (name: MediaSessionAction, seekTime?: number) => handlers.get(name)?.({ action: name, seekTime });
	return { session, handlers, events, action, snapshot, fire, music: new MusicSession() };
}

test("publishes bounded display labels only after play; paused clock does not advance with Voice", (t) => {
	const { music, session, snapshot, action, handlers } = fixture(t);
	music.update({ ...snapshot, playing: false }, action);
	assert.equal(session.metadata, null);
	music.update(
		{
			...snapshot,
			title: " Song\n\u202e title ",
			artist: "https://example.invalid/secret",
			album: "a".repeat(200),
			position: 30,
		},
		action,
	);
	const metadata = session.metadata as MediaMetadataInit | null;
	assert.deepEqual({ ...metadata }, { title: "Song title", artist: "", album: "a".repeat(160) });
	assert.deepEqual(session.position, { duration: 25, position: 25, playbackRate: 1 });
	music.update({ ...snapshot, playing: false }, action);
	assert.equal(session.metadata, metadata);
	assert.equal(session.position, undefined);
	assert.equal(session.playbackState, "none");
	music.update(undefined, action);
	assert.equal(session.metadata, null);
	assert.equal(handlers.size, 0);
});

test("remote actions use the latest controller, validate seeks and reject stale occurrences", (t) => {
	const { music, snapshot, action, handlers, fire, events } = fixture(t);
	music.update(snapshot, () => assert.fail("old controller"));
	music.update({ ...snapshot }, action);
	fire("play");
	fire("pause");
	fire("stop");
	fire("nexttrack");
	fire("previoustrack");
	fire("seekto", Number.NaN);
	fire("seekto");
	fire("seekto", -2);
	fire("seekto", 4.25);
	fire("seekto", 99);
	music.update({ ...snapshot, playing: false }, action);
	fire("play");
	assert.deepEqual(events, [
		["pause"],
		["stop"],
		["next"],
		["previous"],
		["seek", 0],
		["seek", 4.25],
		["seek", 25],
		["play"],
	]);
	const prev = handlers.get("nexttrack");
	music.update({ ...snapshot, key: {} }, action);
	prev?.({ action: "nexttrack" });
	const pause = handlers.get("pause");
	music.dispose();
	music.dispose();
	pause?.({ action: "pause" });
	assert.equal(events.length, 8);
});

test("never overwrites another publisher or clears its controls on teardown", (t) => {
	const { music, snapshot, session, action, handlers, events } = fixture(t);
	const other = { title: "Other" };
	session.metadata = other;
	music.update(snapshot, action);
	assert.equal(session.metadata, other);
	assert.equal(handlers.size, 0);
	session.metadata = null;
	music.update(snapshot, action);
	const stale = handlers.get("nexttrack");
	const handler = () => {};
	session.metadata = other;
	handlers.set("nexttrack", handler);
	session.position = { position: 42, duration: 60 };
	stale?.({ action: "nexttrack" });
	music.dispose();
	assert.equal(session.metadata, other);
	assert.equal(session.position.position, 42);
	assert.equal(handlers.get("nexttrack"), handler);
	assert.deepEqual(events, []);
});

test("unsupported actions and unavailable APIs do not break playback or leave a live callback", (t) => {
	const { music, snapshot, session, action, handlers, fire, events } = fixture(t);
	const bind = session.setActionHandler;
	session.setActionHandler = (name, handler) => {
		if (name === "stop" || !handler) throw Error();
		bind(name, handler);
	};
	session.setPositionState = () => {
		throw Error();
	};
	music.update(snapshot, action);
	fire("pause");
	music.dispose();
	fire("pause");
	assert.equal(handlers.has("stop"), false);
	assert.deepEqual(events, [["pause"]]);
	assert.equal(session.metadata, null);
	Object.defineProperty(navigator, "mediaSession", {
		get() {
			throw Error();
		},
	});
	music.update(snapshot, action);
	music.dispose();
});

test("unknown duration and unseekable routes clear stale timing and seek", (t) => {
	const { music, snapshot, session, action, handlers, events } = fixture(t);
	music.update(snapshot, action);
	const seek = handlers.get("seekto");
	music.update({ ...snapshot, duration: Infinity }, action);
	assert.equal(session.position, undefined);
	assert.equal(handlers.has("seekto"), false);
	music.update({ ...snapshot, seekable: false }, action);
	seek?.({ action: "seekto", seekTime: 3 });
	music.update(snapshot, action);
	seek?.({ action: "seekto", seekTime: 6 });
	assert.deepEqual(events, []);
	music.dispose();
});

test("WebKit element play or priming pause is not a foreign metadata claim", (t) => {
	const { music, snapshot, session, action } = fixture(t);
	for (const state of ["playing", "paused"]) {
		session.playbackState = state;
		music.update(snapshot, action);
		assert.equal(session.metadata?.title, "Fixture");
		music.dispose();
		assert.equal(session.playbackState, state);
	}
});

test("media labels use only safe filename fallback, progress does not reclaim foreign ownership", (t) => {
	const { music, session, snapshot, action } = fixture(t);
	music.update({ ...snapshot, title: "https://fixture.invalid/private", filename: "Sample.flac" }, action);
	assert.equal(session.metadata?.title, "Sample.flac");
	assert.equal(music.owns(snapshot.key), true);
	session.metadata = { title: "Other" };
	assert.equal(music.owns(snapshot.key), false);
	music.dispose();
	assert.equal(session.metadata.title, "Other");
});

test("park only the paused spare and restore only Music-owned muting at handoff", async (t) => {
	const prior = Object.getOwnPropertyDescriptor(globalThis, "Audio");
	t.after(() => {
		if (prior) Object.defineProperty(globalThis, "Audio", prior);
		else Reflect.deleteProperty(globalThis, "Audio");
	});
	for (const initial of [false, true]) {
		const writes: boolean[] = [];
		let muted = initial;
		class Spare {
			paused = true;
			get muted() {
				return muted;
			}
			set muted(value: boolean) {
				assert.ok(this.paused);
				writes.push(value);
				muted = value;
			}
			async play() {
				this.paused = false;
			}
			pause() {
				this.paused = true;
			}
		}
		Object.defineProperty(globalThis, "Audio", { configurable: true, value: Spare });
		const preparation = new PreparedAudio();
		await Promise.resolve();
		assert.equal(muted, true);
		const element = preparation.take();
		assert.ok(element?.paused);
		assert.equal(element.muted, initial);
		assert.equal(preparation.take(), undefined);
		assert.deepEqual(writes, initial ? [] : [true, false]);
	}
});

test("directional seeks use valid relative seconds and release when unavailable", (t) => {
	const { music, snapshot, action, handlers, events } = fixture(t);
	music.update(snapshot, action);
	for (const seekOffset of [0, -1, Number.NaN, 2])
		handlers.get("seekforward")?.({ action: "seekforward", seekOffset });
	handlers.get("seekbackward")?.({ action: "seekbackward" });
	assert.deepEqual(events, [
		["forward", 2],
		["backward", 10],
	]);
	music.update({ ...snapshot, seekable: false }, action);
	for (const name of ["seekforward", "seekbackward", "seekto"] as const) assert.ok(!handlers.has(name));
});
