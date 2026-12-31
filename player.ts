import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { Command, Reply } from "./commands/contract.ts";
import type { JukeView } from "./commands/jukebox.ts";
import { destination } from "./commands/seek.ts";
import { diag } from "./diagnostics.ts";
import { discover } from "./discovery.ts";
import type { Driver, Snapshot } from "./driver-contract.ts";
import { SpeechPolicy } from "./duck.ts";
import { type Listening, Pairings, type ReturnCue, sameCue, selection, unchanged } from "./jukebox-client.ts";
import { limit, selectedFiles, trackMime } from "./local.ts";
import type { Action } from "./origin.ts";
import { resolveQuery } from "./play-query.ts";
import type { Library, Track } from "./provider.ts";
import { Expired } from "./providers/cloud/dropbox.ts";
import { Queue } from "./queue.ts";
import { QueueJournal, type QueueStore, restoreQueue } from "./queue-memory.ts";
import { offered, Relay, streamMime, type Ticket, waveMime } from "./relay.ts";
import { WindowedQueue } from "./selection.ts";
import { source } from "./source.ts";
import { prepareSwitch, switchRoute, UnsupportedWave } from "./switch-source.ts";

type Switch = {
	prior?: Listening;
	from?: ReturnCue;
	previous?: Snapshot;
	target: Listening;
	track: Track;
	timeout: ReturnType<typeof setTimeout>;
	deadline: number;
	route: ReturnType<typeof switchRoute>;
	lease?: string;
	file?: ReturnType<typeof source>;
	ready: boolean;
};

type Phase = "idle" | "buffering" | "loading" | "playing" | "paused" | "talking" | "error";
type Result = Reply | { accepted: true };

export const audioRequired = "Install or enable the matching Pi Roam Audio plugin first. See Music’s install guide.";

export class Player {
	library?: Library;
	queue = new Queue();
	queueMessage = "";
	queueWarning = false;

	readonly speech = new SpeechPolicy(() => {
		this.#configure();
		this.#notify();
	});
	#listeners = new Set<() => void>();
	#revision = 0;
	#generation = 0;
	#owner?: string;
	#journal?: QueueJournal;
	#seconds = 0;
	#message = "";
	#talk = false;
	#agent = false;
	#epoch = 0;
	#reads = new AbortController();
	#scope?: object;
	#pending = false;
	#offline = false;
	#guard?: string;
	#checking?: string;
	epoch = () => this.#epoch;
	get online() {
		return !this.#offline && (!this.#driver?.continuity || this.#driver.continuity.state === "live");
	}
	get available() {
		return this.online && !this.#pending && !this.#checking;
	}
	#permission = {
		signal: () =>
			this.available && (!this.listener || this.listener.output.active) ? this.#reads.signal : AbortSignal.abort(),
		playing: (id: string) => {
			const current = this.sharedState ?? this.#active;
			return (
				this.available &&
				(!this.listener || this.listener.output.active) &&
				current?.id === id &&
				(current.phase === "playing" || current.phase === "loading")
			);
		},
	};
	#revalidate() {
		const active = this.#active;
		if (this.available && active?.id && active.phase === "buffering") this.#driver?.continueAfterGap?.(active.id);
		this.#notify();
	}
	transport(connected: boolean) {
		if (this.#offline === !connected) return;
		this.#offline = !connected;
		if (!connected) {
			this.checkpoint();
			this.#discardSwitch();
			this.#epoch++;
			this.#token++;
			this.#reads.abort();
			this.#reads = new AbortController();
			this.#pending = this.#agent;
			if (this.listener) {
				if (
					this.listener.output.resumable &&
					(this.sharedState?.phase === "playing" || this.sharedState?.phase === "buffering")
				)
					this.listener.output.interrupt();
				else this.leave(this.listener);
			}
			if (this.library?.remembered && (this.track || this.listener)) {
				if (this.#guard) this.#checking ??= this.#guard;
				else this.#reset();
			}
		}
		this.#revalidate();
	}
	guard(value: string) {
		if (this.#guard !== value && (this.#switch || this.resumeCue || this.#startingFrom)) {
			this.#discardSwitch();
			this.#notify();
		}
		this.#guard = value;
	}
	get checking() {
		return this.#checking;
	}
	checked(epoch: number, ok: boolean) {
		if (epoch !== this.#epoch || !this.#checking) return;
		this.#checking = undefined;
		if (this.#binding) this.#binding.unverified = !ok;
		if (!ok) this.#reset();
		this.#revalidate();
	}
	confirmAccess(epoch: number, scope: object) {
		if (epoch !== this.#epoch) return;
		if (this.#scope !== scope) this.#cueEpoch++;
		if (this.#pending && this.#scope !== scope) this.revokeAccess();
		this.#scope = scope;
		if (this.#pending) {
			this.#pending = false;
			this.#revalidate();
		}
	}
	#restore?: { person: string; signal: AbortSignal };
	#binding?: { person: string; driver: Driver; sessionAudio?: boolean; unverified?: boolean };

	#window?: WindowedQueue;
	#token = 0;
	snapshot = () => this.#revision;
	subscribe = (fn: () => void) => {
		this.#listeners.add(fn);
		return () => {
			this.#listeners.delete(fn);
		};
	};
	#notify() {
		this.#revision++;
		for (const fn of this.#listeners) fn();
	}
	get track() {
		return this.queue.track;
	}
	get generation() {
		return this.#generation;
	}
	belongsTo(person: string) {
		return person === this.#owner;
	}
	pairedWith(person: string) {
		return this.#binding?.person === person ? this.#binding.driver.signal : undefined;
	}
	formatsFor(person: string) {
		return this.#binding?.person === person ? this.#binding.driver.supports : undefined;
	}
	#formatError = "";
	#unsupported(track: Track) {
		const bound = this.#driver?.snapshot().route;
		if (this.library?.named && this.#driver && switchRoute(this.#driver) === "blob")
			return "Stop Voice before switching from a file to library streaming.";
		if (
			!track.file &&
			((track.stream && bound === "blob" && (track.bytes ?? 0) > limit) || (!track.stream && bound === "range"))
		)
			return "Stop Voice, then choose this track in the queue to switch playback formats.";
		if (!track.file && !track.stream && track.bytes !== undefined && track.bytes > limit)
			return "Track exceeds the 64 MiB server limit.";
		const mime = trackMime(track, track.codec ?? track.type);
		if (
			this.library?.named &&
			(!mime ||
				this.#driver?.supports?.(mime, "range") !== true ||
				((mime === "audio/mpeg" || mime === "audio/mp4") && !this.#driver.acceptsCompressed))
		)
			return "This track needs a compatible range player and browser.";
		const route = (track.file ? !selectedFiles.has(track) : track.stream) ? "range" : "blob";
		return mime && this.#driver?.supports?.(mime, route) === false
			? "Track unsupported by this source or browser."
			: "";
	}
	playable = (track: Track) => !this.#unsupported(track);
	#canStart(track?: Track) {
		if (!track) return false;
		this.#formatError = this.#unsupported(track);
		if (!this.#formatError) return true;
		this.#notify();
		return false;
	}
	get #driver() {
		if (!this.library) return this.#binding?.driver;
		return this.#binding?.person === this.#owner ? this.#binding?.driver : undefined;
	}
	devices = () => this.#driver?.devices;
	relayIssue(view: JukeView) {
		const share = offered(view),
			driver = this.#driver;
		if (!share) return "Shared recording unavailable.";
		const mime = streamMime(share.type);
		if (!mime) return "Music can’t stream this shared format. Pair your own recording instead.";
		if (!driver) return audioRequired;
		const voice = driver.voiceOutput?.();
		if (voice === "solo" || voice === "pending")
			return "Wait for Voice or turn it off, start this recording, then start Voice again.";
		if (voice !== "idle" && voice !== "shared") return "Waiting for audio output.";
		if (switchRoute(driver) === "blob")
			return "Different audio format. Pause on this device and turn Voice off before retrying.";
		if (mime === waveMime && (!driver.acceptsWave || driver.supports?.(mime, "range") !== true))
			return "This browser cannot stream shared PCM WAV.";
		if (driver.supports?.(mime, "range") === false) return "This browser cannot stream shared FLAC.";
		return "";
	}
	#releaseSessionAudio() {
		const binding = this.#binding;
		if (binding?.sessionAudio && !this.listener && !this.#switch && binding.driver.voiceOutput?.() === "idle") {
			binding.sessionAudio = false;
			if (!this.library) this.#configure();
		}
	}
	#selected(binding: Pick<Listening, "session" | "relay">, view: JukeView) {
		const paired = this.pairs(binding.session).resolve(view.queue[view.index], this.library);
		if (!binding.relay) return paired;
		if (!paired && binding.relay.matches(view)) return binding.relay.track;
	}
	listener?: Listening;
	#switch?: Switch;
	#startingFrom?: ReturnCue;
	resumeCue?: ReturnCue;
	get candidate() {
		return this.#switch?.target;
	}
	#discardSwitch() {
		const pending = this.#switch;
		if (pending) {
			this.#switch = undefined;
			clearTimeout(pending.timeout);
			pending.file?.close();
			pending.target.output.release();
			this.#releaseSessionAudio();
		}
		this.#startingFrom = undefined;
		this.resumeCue = undefined;
	}
	canReturn(cue: ReturnCue, view: JukeView) {
		return (
			this.resumeCue === cue &&
			(!cue.relay || !this.relayIssue(view)) &&
			!this.listener &&
			this.available &&
			sameCue(cue.view, view) &&
			this.#selected(cue, view) === cue.track &&
			this.playable(cue.track)
		);
	}

	readonly publications = new Map<SessionId, import("./sharing.tsx").Publication>();
	readonly #pairings = new Map<string, Pairings>();
	pairs(session: string) {
		let pairs = this.#pairings.get(session);
		if (!pairs) {
			pairs = new Pairings();
			this.#pairings.set(session, pairs);
		}
		return pairs;
	}
	queueViewChanged = () => this.#notify();
	#shared?: ReturnType<typeof source>;
	#jukeboxError?: { message: string; session: SessionId; share?: string; key?: string; guard: string };
	errorFor(session: SessionId, view: JukeView) {
		const error = this.#jukeboxError;
		if (!error || error.session !== session || error.guard !== view.guard) return "";
		if (error.share && (offered(view)?.id !== error.share || selection(view)?.key !== error.key)) return "";
		return error.message;
	}
	get sharedState() {
		if (!this.#shared) return undefined;
		const snapshot = this.#driver?.snapshot();
		return snapshot?.id === this.#shared.item.id ? snapshot : undefined;
	}
	positionOf(view: JukeView, now: number) {
		return this.#binding?.driver.position?.(view, view.queue[view.index]?.duration ?? 0, now) ?? view.pos;
	}
	join(session: SessionId, view: JukeView, prior?: Listening) {
		const initial = selection(view);
		const pairs = this.pairs(session);
		const paired = pairs.resolve(view.queue[view.index], this.library);
		const share = offered(view);
		const relay =
			!paired && share && !this.relayIssue(view) ? new Relay(share, view.queue[view.index].title) : undefined;
		const track = paired ?? relay?.track;
		if (
			this.listener !== prior ||
			prior?.session === session ||
			!this.available ||
			!this.#driver?.listen ||
			!initial?.lease ||
			!initial.guard ||
			!initial.barrier ||
			(initial.duration > 0 && initial.pos >= initial.duration) ||
			!track ||
			!this.playable(track) ||
			this.refreshing
		)
			return false;
		if (this.#switch) return false;
		const from = prior && this.#selected(prior, prior.view);
		if (prior && (!from || !prior.output.active || this.sharedState?.phase !== "playing")) return false;
		const output = this.#driver.listen(initial, prior?.output);
		if (!output) return false;
		const target = { session, pairs, output, view, relay };
		if (prior || (relay && (this.#window || track.file?.mime === waveMime))) {
			this.#switch = {
				prior,
				target,
				previous: this.#active,
				from:
					prior && from
						? { session: prior.session, view: prior.view, track: from, relay: prior.relay }
						: undefined,
				track,
				ready: false,
				deadline: performance.now() + 15000,
				route: switchRoute(this.#driver),
				timeout: setTimeout(
					() => this.leave(target, "Switch timed out. Check the recording and try again."),
					15000,
				),
			};
		} else {
			this.checkpoint();
			this.#reset();
			this.listener = target;
		}
		if (relay && !this.library && this.#binding && !this.#binding.sessionAudio) {
			if (this.#binding.driver.voiceOutput?.() !== "idle") {
				this.leave(target, "Wait for Voice or turn it off before joining.");
				return false;
			}
			this.#binding.sessionAudio = true;
			this.#configure();
		}
		this.#jukeboxError = undefined;
		this.#notify();
		return true;
	}
	#originValid(pending: Switch) {
		if (pending.prior) return pending.prior.output.active && this.sharedState?.phase === "playing";
		return this.#active?.id === pending.previous?.id && this.#active?.phase === pending.previous?.phase;
	}
	#preflight(pending: Switch, view: JukeView) {
		const { prior, from, target, track } = pending;
		if (
			this.listener !== prior ||
			!this.#originValid(pending) ||
			performance.now() >= pending.deadline ||
			!view.lease ||
			(pending.lease !== undefined && pending.lease !== view.lease) ||
			(prior && from && (!unchanged(from.view, prior.view) || this.#selected(prior, prior.view) !== from.track)) ||
			!unchanged(target.view, view) ||
			this.#selected(target, view) !== track ||
			!this.playable(track) ||
			!this.#driver ||
			pending.route !== switchRoute(this.#driver)
		) {
			this.leave(target, "Session changed. Check the queue before switching.");
			return false;
		}
		if (!pending.file) {
			pending.lease = view.lease;
			const open = async (driver: Driver) => {
				pending.file = source(track, this.#permission);
				await prepareSwitch(pending.file.item, driver, this.#reads.signal);
			};
			void open(this.#driver).then(
				() => {
					if (this.#switch !== pending) return;
					pending.ready = true;
					this.#notify();
				},
				(error) => {
					if (this.#switch !== pending) return;
					this.leave(
						target,
						error instanceof UnsupportedWave
							? "This WAV profile isn’t supported. Pair a local recording or use standard PCM WAV."
							: "Could not open that recording. Check the file or pairing.",
					);
				},
			);
		}
		return pending.ready;
	}
	follow(listener: Listening, view: JukeView, now: number, ticket?: Ticket) {
		if (!this.available || (listener !== this.listener && listener !== this.candidate)) return;
		if (listener.relay) {
			listener.relay.ticket = ticket;
			if (!listener.output.active) {
				const reason = this.relayIssue(view);
				if (reason) return this.leave(listener, reason);
			}
		}
		const pending = this.#switch;
		const staging = pending?.target === listener ? pending : undefined;
		if (staging) {
			if (!this.#preflight(staging, view)) return;
		} else if (listener !== this.listener) return;
		else if (pending?.from && !unchanged(pending.from.view, view))
			this.leave(pending.target, "Session changed. Check the queue before switching.");
		const selected = selection(view);
		const changed = listener.output.active ? "" : "Session changed. Play here to join again.";
		if (listener.relay && listener.view.queue[listener.view.index]?.key !== view.queue[view.index]?.key)
			listener.relay = undefined;
		listener.view = view;
		const track = this.#selected(listener, view);
		if (!selected) return this.leave(listener, changed);
		if (!track || !this.playable(track))
			return this.leave(
				listener,
				listener.relay
					? "Sharing ended or the recording is unavailable."
					: "Pair this track with a playable local file to listen.",
			);
		return listener.output.advance(selected, now, {
			start: (offset) => {
				if (!listener.output.active || !this.available) return false;
				if (listener.relay && this.relayIssue(view)) return false;
				if (staging) {
					if (this.#switch !== staging || this.listener !== staging.prior || !staging.file) return false;
					this.#switch = undefined;
					clearTimeout(staging.timeout);
					if (!staging.prior && this.#window) {
						this.checkpoint();
						this.#reset(false);
					}
					this.#startingFrom = staging.from;
					this.listener = listener;
					this.#shared?.close();
					this.#shared = staging.file;
					this.#notify();
				} else {
					if (this.listener !== listener) return false;
					this.#shared?.close();
					this.#shared = source(track, this.#permission);
				}
				return this.#driver?.dispatch({ type: "play", selection: { current: this.#shared.item }, offset }) ?? false;
			},
			leave: (message) => {
				const resume = this.listener === listener && message ? this.#startingFrom : undefined;
				this.leave(listener, message ?? changed, resume);
			},
		});
	}
	leave(listener: Listening, message = "", resume?: ReturnCue): undefined {
		const share = listener === this.listener && this.#shared ? undefined : listener.relay?.track.id;
		if (this.#switch?.target === listener) this.#discardSwitch();
		else if (this.listener === listener) {
			this.#reset();
			this.resumeCue = resume;
		} else return;
		this.#jukeboxError = message
			? { message, session: listener.session, guard: listener.view.guard, share, key: selection(listener.view)?.key }
			: undefined;
		this.#notify();
	}
	get #active() {
		const snapshot = this.#driver?.snapshot();
		return snapshot?.id && snapshot.id === this.#window?.id ? snapshot : undefined;
	}
	bindPort(person: string, connect: (permission: AbortSignal) => Driver | undefined) {
		if (this.#binding) return;
		const grant = new AbortController();
		const driver = connect(grant.signal);
		if (!driver || driver.signal.aborted) {
			grant.abort();
			return;
		}
		this.#binding = { person, driver };
		const ready = (id: string) =>
			!!this.track &&
			this.available &&
			!this.#window &&
			!this.listener &&
			this.phase === "paused" &&
			this.#journal?.resume(this.queue) === id;
		driver.devices?.attachResume?.(
			{
				subscribe: this.subscribe,
				playing: () => {
					const id = this.#journal?.resume(this.queue);
					return id && !this.listener && this.available && this.phase === "playing"
						? { id, agent: this.#agent }
						: undefined;
				},
				ready,
				play: (id) => ready(id) && this.#start(false),
			},
			grant.signal,
		);
		const end = () => {
			if (this.#binding?.driver !== driver) return;
			this.checkpoint();
			this.#binding = undefined;
			this.#reset(false);
			grant.abort();
			this.#notify();
		};
		const unsubscribe = driver.continuity?.subscribe(() => {
			if (driver.continuity?.state === "held") this.transport(false);
			if (driver.continuity?.state === "closed") end();
			if (driver.continuity?.state === "live") {
				this.#releaseSessionAudio();
				this.#configure();
			}
			this.#revalidate();
		});
		if (unsubscribe) grant.signal.addEventListener("abort", unsubscribe, { once: true });
		driver.signal.addEventListener("abort", end, { once: true, signal: grant.signal });
		driver.addEventListener("change", this.#change, { signal: grant.signal });
		driver.addEventListener(
			"native-stop",
			({ detail }) => {
				if (!detail?.id || this.listener || driver !== this.#driver || this.#active?.id !== detail.id) return;
				this.queue.uncue();
				this.#seconds = 0;
				this.#reset(false);
				this.checkpoint();
				this.#notify();
			},
			{ signal: grant.signal },
		);
		driver.addEventListener(
			"seeking",
			() => {
				this.#cueEpoch++;
			},
			{ signal: grant.signal },
		);
		driver.addEventListener(
			"seeked",
			() => {
				this.#cueEpoch++;
				if (this.#active) this.#journal?.progress(this.queue, this.#seconds);
			},
			{ signal: grant.signal },
		);
		this.#configure();
		this.#notify();
		return end;
	}
	#lastPhase?: Snapshot["phase"];
	#change = () => {
		this.#releaseSessionAudio();
		const snapshot = this.#driver?.snapshot();
		if (snapshot?.id && snapshot.id === this.#staging) return;
		const window = this.#window;
		if (this.#startingFrom && this.sharedState?.phase === "playing") this.#startingFrom = undefined;
		if (this.#switch && !this.#originValid(this.#switch)) this.#discardSwitch();
		if (
			this.listener &&
			this.#shared &&
			(!snapshot?.id ||
				(snapshot.id === this.#shared.item.id && (snapshot.phase === "paused" || snapshot.phase === "suspended")))
		) {
			this.leave(this.listener);
			return;
		}
		if (window && snapshot) {
			if (!snapshot.id) {
				this.checkpoint();
				this.#reset(false);
			} else {
				const moved = snapshot.id !== window.id;
				if (moved) {
					this.#formatError = "";
					if (!window.move(this.queue, snapshot.id)) {
						this.#reset();
						this.#notify();
						return;
					}
					this.#token++;
					this.#driver?.dispatch({ type: "queue", selection: window.selection() });
				}
				if (snapshot.phase === "playing") this.#talk = false;
				if (this.track && (snapshot.phase === "playing" || snapshot.phase === "paused"))
					this.#journal?.observe(this.track, snapshot.seekable ? snapshot.duration : 0);
				const prior = this.#seconds;
				this.#seconds = snapshot.phase === "ended" ? 0 : snapshot.position;
				const transition = this.#lastPhase !== snapshot.phase;
				this.#lastPhase = snapshot.phase;
				if (transition) this.#cueEpoch++;
				if (transition && snapshot.phase === "paused") this.queue.invalidate();
				if (moved || transition) this.checkpoint();
				else if (snapshot.phase !== "playing" || Math.floor(prior / 5) !== Math.floor(this.#seconds / 5))
					this.#journal?.progress(this.queue, this.#seconds);
			}
		}
		this.#notify();
	};
	#configure() {
		const pair = this.#binding;
		if (!pair) return;
		const allowed = pair.person === this.#owner || (!this.library && !!pair.sessionAudio);
		const restoring = this.#restore?.person === pair.person && !this.#restore.signal.aborted;
		pair.driver.dispatch({
			type: "configure",
			shared: allowed || restoring,
			...(!this.library && !this.#restore && !allowed ? { idleVoice: true } : {}),
			ranges: restoring || !!pair.sessionAudio || (allowed && this.library?.ranges === true),
			duck: allowed && this.speech.available,
			quiet: allowed && this.speech.quiet,
			lock: allowed,
		});
	}
	get playbackGain() {
		return this.phase === "playing" ? this.#active?.gain : undefined;
	}
	get waitingForOutput() {
		return this.#active?.phase === "suspended";
	}
	beginRestore(person: string, signal: AbortSignal) {
		if (this.library || signal.aborted) return;
		this.#restore = { person, signal };
		this.#configure();
	}
	cancelRestore(signal?: AbortSignal) {
		if (this.library || (signal && this.#restore?.signal !== signal)) return;
		this.#restore = undefined;
		this.#configure();
	}
	get phase(): Phase {
		if (!this.track) return this.refreshing && !this.library?.tracks.length ? "loading" : "idle";
		if (this.#message) return "error";
		const phase = this.#active?.phase;
		if (phase === "buffering" || phase === "loading" || phase === "playing" || phase === "error") return phase;
		return this.#talk ? "talking" : "paused";
	}
	get loading() {
		if (this.phase === "buffering") return "Buffering…";
		if (this.phase !== "loading") return "";
		switch (this.#active?.reason) {
			case "opening":
				return "Opening browser audio…";
			case "header":
			case "frames":
				return "Waiting for track data…";
			case "init":
			case "append":
				return "Buffering audio…";
			case "submitted":
				return "Waiting for playback to start…";
			default:
				return "Loading…";
		}
	}
	get hasOutput() {
		return !!this.#driver;
	}
	get error() {
		if (this.library && !this.hasOutput) return audioRequired;
		if (this.phase !== "loading" && this.devices()?.snapshot().outputBlocked)
			return "Choose a speaker in Audio output, then start playback again. If unavailable, check system output and reload.";
		if (this.#message) return this.#message;
		if (this.waitingForOutput) return "Playback suspended by the system.";
		if (this.phase === "error") {
			switch (this.#active?.reason) {
				case "unsupported":
					return "This track cannot be streamed in this browser.";
				case "stream":
					return this.track && !this.track.file && this.track.stream
						? "Cannot stream this FLAC. Check its audio profile and server range support, or try Files."
						: "Could not load or buffer this stream.";
				case "media":
					return "The browser could not play this media.";
				case "denied":
					return "The browser did not start playback.";
				default:
					return "Could not play this track.";
			}
		}
		return this.#formatError;
	}
	get position() {
		return this.#active?.position ?? this.#seconds;
	}
	get duration() {
		const duration = this.#active?.duration;
		return duration && Number.isFinite(duration) ? duration : 0;
	}
	get seekable() {
		return !!this.#active?.seekable;
	}
	get seekToken() {
		return this.#token;
	}
	seek(seconds: number, token: number) {
		this.#cueEpoch++;
		this.#libraryProbe?.abort();
		if (!this.available || token !== this.#token || !this.seekable || !Number.isFinite(seconds)) return false;
		return this.#driver?.dispatch({ type: "seek", position: seconds }) ?? false;
	}
	checkpoint = () => this.#journal?.checkpoint(this.queue, this.#seconds);
	lifecycle = () => this.checkpoint();
	#reset(stop = true) {
		this.#libraryProbe?.abort();
		this.#discardSwitch();
		this.#formatError = "";
		this.#token++;
		const window = this.#window;
		this.#window = undefined;
		this.#lastPhase = undefined;
		const shared = this.#shared;
		this.#shared = undefined;
		const listener = this.listener;
		this.listener = undefined;
		listener?.output.release();
		shared?.close();
		this.#message = "";
		this.#agent = false;
		this.#pending = false;
		this.#checking = undefined;
		this.#talk = false;
		window?.close();
		if (stop && (window || shared)) this.#driver?.dispatch({ type: "stop" });
		this.#releaseSessionAudio();
	}
	#updated() {
		this.#formatError = "";
		if (!this.track) {
			this.#seconds = 0;
			this.#reset();
		} else if (this.#window) {
			this.#window.update(this.queue);
			if (!this.#driver?.dispatch({ type: "queue", selection: this.#window.selection() })) this.#reset();
		}
		this.checkpoint();
		this.#notify();
	}
	connect(person: string, source: Library, generation: number, store?: QueueStore, restore?: AbortSignal) {
		if (
			(source.named && (this.listener || this.candidate)) ||
			generation !== this.#generation ||
			this.library ||
			(!source.tracks.length && !source.refresh)
		) {
			source.dispose?.();
			return;
		}
		if (
			!source.remembered ||
			!restore ||
			restore.aborted ||
			restore !== this.#restore?.signal ||
			this.#restore?.person !== person
		)
			this.cancelRestore();

		this.#restore = undefined;
		this.#generation++;
		this.#owner = person;
		this.library = source;
		if (source.remembered) {
			try {
				if (!store) throw Error();
				const saved = store.initial ? restoreQueue(store.initial, source.tracks) : undefined;
				if (saved) {
					this.queue.restore(saved.entries, saved.cue);

					this.#seconds = saved.seconds;
				}
				const journal: QueueJournal = new QueueJournal(
					store,
					this.queue,
					this.#seconds,
					(message, warning = false) => {
						if (this.#journal !== journal) return;
						this.queueWarning = warning;
						this.queueMessage = message;
						this.#notify();
					},
				);
				this.#journal = journal;
				this.queueMessage = saved ? `Queue restored${this.#seconds ? ` · ${this.#seconds}s` : ""}.` : "";
				if (saved?.missing) journal.checkpoint(this.queue, this.#seconds, true);
			} catch {
				this.queueWarning = true;
				this.queueMessage = "Queue storage unavailable. Changes are for this visit only.";
			}
		}
		this.#configure();
		this.#notify();
	}
	refreshing = false;
	refreshMessage = "";
	refresh = async () => {
		const source = this.library;
		if (this.listener || !this.available || !source?.refresh || this.refreshing) return;
		this.refreshing = true;
		this.refreshMessage = "";
		this.#notify();
		try {
			const tracks = await source.refresh();
			if (this.library !== source) return;
			const previous = this.track;
			const empty = !source.tracks.length;
			source.tracks = tracks;

			this.#formatError = "";
			this.queue.reconcile(tracks);
			if (previous && !this.track) {
				this.#seconds = 0;
				this.#reset();
			}
			this.refreshMessage = tracks.length ? "Library refreshed." : "No supported audio yet.";
			if (empty || !tracks.length || (previous && !this.track))
				this.#message = tracks.length ? "" : this.refreshMessage;
		} catch (error) {
			if (this.library !== source) return;
			this.refreshMessage =
				error instanceof Expired
					? "Dropbox authorization expired. Disconnect, then authorize Dropbox again."
					: "Could not refresh. Retry or reconnect Dropbox.";
			if (!source.tracks.length) this.#message = this.refreshMessage;
		} finally {
			if (this.library === source) {
				this.refreshing = false;
				this.#updated();
			}
		}
	};
	disconnect = () => {
		this.checkpoint();
		this.#journal = undefined;
		if (this.#binding) this.#binding.unverified = false;
		this.queueWarning = false;
		this.queueMessage = "";
		this.#seconds = 0;
		this.#generation++;
		this.#reset();
		this.#restore = undefined;
		const previous = this.library;
		this.library = undefined;
		this.#owner = undefined;
		this.#pairings.clear();
		this.#jukeboxError = undefined;
		this.refreshing = false;
		this.refreshMessage = "";
		this.queue = new Queue();
		this.#configure();
		previous?.dispose?.();
		this.#notify();
	};
	queueState() {
		return {
			revision: this.queue.revision,
			total: this.queue.entries.length,
			current: this.queue.current,
			phase: this.phase,
			...(this.waitingForOutput ? { waitingForOutput: true } : {}),
		};
	}
	control = (command: Command, requested = false, atomic = false): Result => {
		if (this.library?.named) return { error: "unavailable" };
		diag(`music.access.take.${command.cmd}`);
		const result = atomic
			? requested && command.cmd === "replace" && command.revision !== undefined && command.ids
				? this.#replaceAndStart(command.ids, command.revision, requested)
				: ({ error: "invalid" } as const)
			: this.#execute(command, true, requested);
		diag("error" in result ? "music.access.reply.rejected" : "music.access.reply.accepted");
		return result;
	};
	revokeAccess = () => {
		this.#cueEpoch++;
		diag("music.access.revoke");
		this.#scope = undefined;
		if (this.#agent) {
			this.checkpoint();
			this.#reset();
			this.#notify();
		}
	};
	#cueEpoch = 0;
	get hasPlayback() {
		return !!(this.track || this.listener || this.candidate);
	}
	localCue(person: string, session: SessionId) {
		if (
			!this.belongsTo(person) ||
			this.#binding?.person !== person ||
			this.#binding.driver.signal.aborted ||
			this.#binding.unverified ||
			!this.available ||
			this.listener ||
			this.#switch ||
			this.refreshing ||
			!this.track
		)
			return;
		const state = this.#binding.driver.snapshot();
		if (this.#window) {
			if (state.id !== this.#window.id || (state.phase !== "playing" && state.phase !== "paused")) return;
		} else if (state.id || state.phase !== "idle" || this.phase !== "paused") return;
		return JSON.stringify([
			session,
			this.#epoch,
			this.#guard,
			this.#generation,
			this.#token,
			state.id,
			this.queue.current,
			this.queue.revision,
			this.phase,
			this.#agent,
			this.#cueEpoch,
		]);
	}
	localAction(person: string, session: SessionId, cue: string, cmd: Action, granted = false) {
		if (!cue || this.localCue(person, session) !== cue) return false;
		if (typeof cmd === "object" && cmd) {
			const active = this.#active;
			const duration = this.#window
				? active?.seekable
					? active.duration
					: undefined
				: this.#journal?.duration(this.queue);
			if (!duration) return false;
			const target = destination(cmd, active?.position ?? this.#seconds, duration);
			if (target === undefined) return false;
			if (this.#window) return this.seek(target, this.#token);
			// A restored selection has no media element. Edit only its saved offset.
			this.#cueEpoch++;
			this.#seconds = target;
			this.checkpoint();
			this.#notify();
			return true;
		}
		switch (cmd) {
			case "next":
			case "previous":
				if (!granted || this.library?.named) return false;
				break;
			case "pause":
			case "talk":
				if (this.phase !== "playing") return false;
				break;
			case "resume":
				if (this.phase !== "paused" && this.phase !== "talking") return false;
				if (!this.#window) return this.#start(this.#agent, true);
				break;
			default:
				return false;
		}
		return "accepted" in this.#execute({ cmd }, this.#agent || cmd === "next" || cmd === "previous");
	}
	execute(command: Command): Result {
		if (this.library?.named && (command.cmd === "next" || command.cmd === "previous")) {
			const index = this.queue.current + (command.cmd === "next" ? 1 : -1);
			const track = this.queue.entries[index];
			if (track && this.#verified.get(track) !== this.#driver) {
				void this.#check(track).then((ok) => {
					if (ok) this.#execute(command, false);
				});
				return { accepted: true };
			}
		}
		this.#libraryProbe?.abort();
		return this.#execute(command, false);
	}
	#execute(command: Command, authorized: boolean, requested = false): Result {
		const tracks = this.library?.tracks;
		const unavailable = { error: "unavailable" } as const;
		if (this.listener || !tracks?.length || (!this.available && (authorized || command.cmd !== "pause")))
			return unavailable;
		const { cmd } = command;
		switch (cmd) {
			case "search":
				return discover(tracks, command.search ?? {});
			case "inspect":
				return { ...this.queueState(), ...this.queue.inspect(command.offset, command.limit) };
			case "clear":
			case "replace":
			case "append":
			case "move":
			case "remove":
			case "insertNext": {
				const error = this.queue.edit(command, tracks);
				if (error) return { error };
				this.#updated();
				return this.queueState();
			}
			case "start": {
				if (command.revision !== this.queue.revision) return { error: "stale" };
				const index = command.position ?? 0;
				if (!this.queue.entries[index]) return { error: "invalid" };
				return this.select(index, authorized, requested) ? this.queueState() : unavailable;
			}
			case "pause":
			case "talk": {
				if (!this.track || (cmd === "talk" && this.phase !== "playing" && this.phase !== "loading")) {
					if (this.#driver?.snapshot().phase === "idle") this.#driver.dispatch({ type: "pause" });
					return unavailable;
				}
				this.pause(cmd === "talk");
				break;
			}
			case "resume": {
				const phase = this.phase;
				const reason = this.#active?.reason;
				const failed =
					phase === "error" &&
					(reason === "stream" || reason === "hidden-denied" || this.#driver?.snapshot().phase === "idle");
				if (!this.track || (phase !== "talking" && phase !== "paused" && !failed)) return unavailable;
				if (!this.#start(authorized)) return unavailable;
				break;
			}
			case "play": {
				const { query } = command;
				if (query !== undefined) {
					const text = query.trim().toLowerCase();
					if (!text || text.length > 100) return { error: "invalid" };
					const prepared = this.#driver?.preparedRoute?.();
					let reason = "";
					const choice = resolveQuery(tracks, text, (track) => {
						reason =
							prepared && track.file && prepared !== (selectedFiles.has(track) ? "blob" : "range")
								? "Stop Voice before switching between files and streaming."
								: this.#unsupported(track);
						return !reason;
					});
					if ("error" in choice) {
						if (choice.error === "unavailable") {
							this.#formatError = reason;
							this.#notify();
						}
						return choice;
					}
					if (authorized) {
						const result = this.#replaceAndStart([choice.track.id], this.queue.revision, requested);
						if ("error" in result) return result;
					} else if (!this.playOnly(choice.track)) return unavailable;
				} else if (!this.#start(authorized)) return unavailable;
				break;
			}
			case "next":
			case "previous": {
				if (!this.track) return unavailable;
				const index = this.queue.current + (cmd === "next" ? 1 : -1);
				if (!this.#canStart(this.queue.entries[index])) return unavailable;
				if (this.#window) {
					if (!this.#driver?.dispatch({ type: cmd })) return unavailable;
					this.#agent ||= authorized;
				} else {
					const talk = this.#talk;
					this.#reset();
					this.#talk = talk;
					this.queue.cue(index);
					this.#seconds = 0;
					this.#updated();
				}
				break;
			}
			default:
				return { error: "invalid" };
		}
		return { accepted: true };
	}
	#libraryProbe?: AbortController;
	readonly #verified = new WeakMap<Track, Driver>();
	async #check(track: Track) {
		this.#libraryProbe?.abort();
		const driver = this.#driver,
			library = this.library;
		if (!driver || !this.available || !library?.named || !library.tracks.includes(track) || !this.#canStart(track))
			return false;
		if (this.#verified.get(track) === driver) return true;
		const pending = new AbortController();
		this.#libraryProbe = pending;
		const file = source(track, this.#permission);
		const revision = this.queue.revision;
		const valid = () =>
			!driver.signal.aborted &&
			!pending.signal.aborted &&
			driver === this.#driver &&
			this.available &&
			this.library === library &&
			revision === this.queue.revision;
		try {
			const signal = AbortSignal.any([pending.signal, driver.signal, AbortSignal.timeout(60000)]);
			const { item } = file;
			if (item.mime === "audio/mpeg" || item.mime === "audio/mp4") {
				if (!(await driver.acceptsCompressed?.(item, signal))) throw Error();
			} else await prepareSwitch(item, driver, signal);
			if (!valid() || signal.aborted || !this.#canStart(track)) return false;
			this.#verified.set(track, driver);
			return true;
		} catch {
			if (valid()) {
				this.#message = "Unable to stream this recording. Check its format, source and Audio output.";
				this.#notify();
			}
			return false;
		} finally {
			file.close();
			if (this.#libraryProbe === pending) this.#libraryProbe = undefined;
		}
	}
	async playLibrary(track: Track) {
		return (await this.#check(track)) && this.playOnly(track);
	}
	#staging?: string;
	#replaceAndStart(ids: string[], revision: number, requested: boolean): Result {
		const unavailable = { error: "unavailable" } as const;
		const tracks = this.library?.tracks;
		const driver = this.#driver;
		if (!driver || !tracks || !this.available || this.listener || this.#staging || this.#binding?.unverified)
			return unavailable;
		if (this.queue.revision !== revision) return { error: "stale" };
		const draft = new Queue();
		const edit = { cmd: "replace", ids } as const;
		const error = draft.edit(edit, tracks);
		if (error) return { error };
		const first = draft.entries[0];
		if (!this.#canStart(first)) return unavailable;
		const route = driver.preparedRoute?.();
		if (route && first.file && route !== (selectedFiles.has(first) ? "blob" : "range")) return unavailable;
		if (!this.#window || typeof document === "undefined" || document.visibilityState === "visible") {
			if ("error" in this.execute({ ...edit, revision }) || !this.select(0, true, requested)) return unavailable;
			return this.queueState();
		}
		const current = this.#active;
		if (!first.file || !requested || !current?.id || !current.prepared || current.phase !== "playing")
			return unavailable;
		draft.cue(0);
		const epoch = this.#cueEpoch;
		const candidate = new WindowedQueue(draft, this.#permission, this.playable);
		// The driver can publish the new occurrence synchronously. Do not treat it as Next.
		this.#staging = candidate.id;
		let accepted = false;
		try {
			accepted = driver.dispatch({
				type: "switch",
				from: current.id,
				selection: candidate.selection(),
				explicitRequest: true,
			});
		} finally {
			this.#staging = undefined;
			if (driver.snapshot().id !== candidate.id) candidate.close();
		}
		if (driver.snapshot().id !== candidate.id) {
			if (this.#window && !driver.snapshot().id) this.#change();
			return unavailable;
		}
		if (
			driver !== this.#driver ||
			this.#window?.id !== current.id ||
			this.#cueEpoch !== epoch ||
			!this.available ||
			this.queue.edit({ ...edit, revision }, tracks)
		) {
			candidate.close();
			driver.dispatch({ type: "stop" });
			return unavailable;
		}
		this.#reset(false);
		this.queue.cue(0);
		this.#seconds = 0;
		this.#window = candidate;
		this.#agent = true;
		this.#change();
		return accepted ? this.queueState() : unavailable;
	}
	playOnly(track: Track) {
		return (
			!!this.#driver &&
			this.#canStart(track) &&
			!("error" in this.execute({ cmd: "replace", ids: [track.id] })) &&
			this.select(0)
		);
	}
	play = () => {
		const track = this.track ?? this.queue.entries[0];
		if (this.library?.named && track && this.#verified.get(track) !== this.#driver) {
			void this.#check(track).then((ok) => {
				if (ok) this.#start(false);
			});
			return;
		}
		this.#start(false);
	};
	select(index: number, authorized = false, requested = false) {
		const track = this.queue.entries[index];
		if (this.library?.named && track && this.#verified.get(track) !== this.#driver) {
			void this.#check(track).then((ok) => {
				if (ok) this.select(index, authorized);
			});
			return true;
		}
		if (this.listener || !this.#driver || !this.available || !this.#canStart(this.queue.entries[index])) return false;
		this.#reset();
		this.queue.cue(index);
		this.#seconds = 0;
		return this.#start(authorized, authorized && requested);
	}
	#start(authorized: boolean, explicitRequest = false) {
		this.#libraryProbe?.abort();
		const driver = this.#driver;
		if (this.listener || !driver || !this.available || !this.#canStart(this.track ?? this.queue.entries[0]))
			return false;
		if (!this.track) this.queue.cue(0);
		if (this.phase === "playing" || this.phase === "loading") return true;
		this.#message = "";
		this.resumeCue = undefined;
		this.#jukeboxError = undefined;
		this.#talk = false;
		if (this.#active?.phase === "error") this.#reset();
		this.#agent = authorized;
		this.#window ??= new WindowedQueue(this.queue, this.#permission, this.playable);
		const accepted = driver.dispatch({
			type: "play",
			selection: this.#window.selection(),
			offset: this.#seconds,
			...(explicitRequest && { explicitRequest: true }),
		});
		if (!accepted && !this.#active) {
			this.#reset(false);
			this.#message = "Audio output is not ready.";
		}
		this.checkpoint();
		this.#notify();
		return accepted;
	}
	pause(talk = false) {
		this.#libraryProbe?.abort();
		if (this.candidate && !this.listener) this.leave(this.candidate);
		if (this.listener) return this.leave(this.listener);
		if (!this.track) return;
		this.#talk = talk;
		const revision = this.queue.revision;
		this.#driver?.dispatch({ type: "pause" });
		if (this.queue.revision === revision) this.queue.invalidate();
		this.checkpoint();
		this.#notify();
	}
}
