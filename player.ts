import type { Command } from "./commands/contract.ts";
import { captureDiagnostics, diag } from "./diagnostics.ts";
import { discover, filterTracks } from "./discovery.ts";
import { SpeechGain } from "./duck.ts";
import { openFlac } from "./flac.ts";
import { limit } from "./local.ts";
import { NativeFrame } from "./native-frame.ts";
import { PreparedAudio } from "./prepared.ts";
import type { Library, Track } from "./provider.ts";
import { Expired } from "./providers/cloud/dropbox.ts";
import { Queue } from "./queue.ts";
import { QueueJournal, type QueueStore, restoreQueue } from "./queue-memory.ts";
import {
	type AudioClient,
	type CommandStart,
	decodeShared,
	type NativeRoute,
	type OutputLoss,
	type SharedOutput,
	type SharedTrack,
	wouldExceedPCM,
} from "./shared.ts";

const outputHoldMs = 12000;
const driftSeconds = 0.25;
const returnGraceMs = 150;
const suspensionWindowMs = 1000;
function duplex() {
	try {
		return (
			(globalThis.navigator as (Navigator & { audioSession?: { type?: string } }) | undefined)?.audioSession
				?.type === "play-and-record"
		);
	} catch {
		return true;
	}
}
function systemPaused(checkMedia = true) {
	try {
		const nav = globalThis.navigator as (Navigator & { audioSession?: { state?: string } }) | undefined;
		return (
			nav?.audioSession?.state === "interrupted" || (checkMedia && nav?.mediaSession?.playbackState === "paused")
		);
	} catch {
		return true;
	}
}
type SwitchKind = "media" | "voice" | "resume" | "end";
async function streamSource(track: Track, signal: AbortSignal, loaded?: Blob) {
	const file = track.flac;
	if (!file) throw Error("Not a FLAC source");
	if (file.size > 256 * 1024) return openFlac(file, signal);
	const local = loaded ?? (await track.load(signal));
	signal.throwIfAborted();
	if (local.size !== file.size) throw Error("FLAC size changed");
	return openFlac(
		{
			size: local.size,
			async read(offset, n) {
				return new Uint8Array(await local.slice(offset, offset + n).arrayBuffer());
			},
		},
		signal,
	);
}
type Phase = "idle" | "loading" | "playing" | "paused" | "talking" | "error";
class NextFile {
	readonly track: Track;
	readonly request = new AbortController();
	readonly pending: Promise<Blob | undefined>;
	ready?: Blob;
	constructor(track: Track) {
		this.track = track;
		this.pending = Promise.resolve()
			.then(() => {
				this.request.signal.throwIfAborted();
				return track.load(this.request.signal);
			})
			.then((blob) => {
				if (this.request.signal.aborted || !blob.size || blob.size > limit) return;
				this.ready = blob;
				return blob;
			})
			.catch(() => undefined);
	}
}
export class Player {
	library?: Library;
	readonly speech = new SpeechGain(
		() => {
			if (this.#decoded) this.#applyGain(this.#decoded);
			this.#native?.route.gain(this.speech.enabled && this.speech.quiet ? 0.2 : 1);
			this.#set(this.phase, this.error);
		},
		() => this.#routeChanged(),
	);
	#opted = false;
	#preparingFor?: string;
	#restoring?: AbortSignal;
	#arming?: number;
	#permission = 0;
	#frame?: NativeFrame;
	#native?: { route: NativeRoute; audio: HTMLAudioElement; primer: boolean };
	#getNative() {
		const native = this.#native;
		return native && this.#audio === native.audio && !!this.#url ? native : undefined;
	}
	get mediaWindow() {
		return this.#getNative()?.audio.ownerDocument.defaultView ?? undefined;
	}
	#cancelBind?: () => void;
	#bindNative() {
		const output = this.#output,
			prepared = this.#spare;
		if (!output?.native || this.#native) return;
		if (!prepared?.primed) {
			diag("music.prepare.wait-primer");
			return;
		}
		if (this.#hidden()) {
			diag("music.prepare.stale.hidden");
			return;
		}
		const trace = captureDiagnostics();
		const primer = prepared.claimPause();
		const audio = prepared.take();
		if (!audio) return;
		this.#spare = undefined;
		audio.removeAttribute("src");
		audio.load();
		if (!audio.ownerDocument?.defaultView || audio.ownerDocument === document) return;
		const deadline = performance.now() + 1500;
		const permission = this.#permission,
			intent = this.#intent;
		let epoch = -1;
		let retry: ReturnType<typeof setTimeout> | undefined;
		const cancel = () => {
			clearTimeout(retry);
			if (this.#cancelBind === cancel) this.#cancelBind = undefined;
		};
		this.#cancelBind = cancel;
		const bind = () => {
			if (this.#cancelBind !== cancel) return;

			if (
				this.#output !== output ||
				!this.#opted ||
				this.#native ||
				this.#hidden() ||
				permission !== this.#permission ||
				intent !== this.#intent ||
				!audio.paused ||
				systemPaused(false) ||
				epoch < 0 ||
				epoch !== output.epoch ||
				!output.available ||
				performance.now() >= deadline
			) {
				trace(epoch < 0 || epoch !== output.epoch ? "music.prepare.stale.epoch" : "music.prepare.stale");
				return cancel();
			}
			if (audio.networkState !== 0 || audio.readyState !== 0) {
				if (retry === undefined) trace("music.prepare.wait-empty");
				retry = setTimeout(bind, retry === undefined ? 0 : 16);
				return;
			}
			cancel();
			const route = output.native?.(audio);
			if (!route || route.signal.aborted) {
				trace("music.prepare.abort.route");
				return;
			}
			trace("music.prepare.bind");
			this.#native = { route, audio, primer };
			route.signal.addEventListener(
				"abort",
				() => {
					if (this.#native?.route !== route) return;
					diag("music.player.loss");
					this.#native = undefined;
					if (this.#audio === audio && this.#url) {
						this.#resumeAt = this.position;
						this.#stop();
						this.#gate = "tap";
						this.#set("paused", "Shared music output interrupted. Return to Pi and tap Play.");
					}
				},
				{ once: true },
			);
			route.gain(this.speech.enabled && this.speech.quiet ? 0.2 : 1);
		};
		const start = (first: number) => {
			epoch = first;
			bind();
		};
		if (output.startupEpoch) {
			trace("music.prepare.wait-context");
			void output.startupEpoch.then(start, cancel);
		} else start(output.epoch);
	}
	#closeFrame() {
		this.#native?.route.dispose();
		this.#native = undefined;
		this.#frame?.dispose();
		this.#frame = undefined;
	}
	#pendingAudio?: PreparedAudio;
	#spare?: PreparedAudio;
	#preparedRoute?: { output: SharedOutput; epoch: number; reason: string };
	#cancelPending() {
		this.#cancelBind?.();
		this.#pendingAudio?.dispose();
		this.#pendingAudio = undefined;
	}
	#pendingStart?: CommandStart;
	#requestStart(output: SharedOutput, request: AbortController) {
		if (!this.#opted || this.#manualStop || this.#gate || systemPaused(false)) return;
		const token = output.requestStart?.(request.signal, this.#native?.primer ?? this.#spare?.claimPause() === true);
		if (this.#native) this.#native.primer = false;
		if (!token || token.signal.aborted) return;
		this.#pendingStart = token;
		token.signal.addEventListener(
			"abort",
			() => {
				if (this.#pendingStart !== token) return;
				if (this.#streaming) this.#manualRoute("FLAC stream canceled or unavailable.");
				else this.#blocked("Voice playback request expired.");
			},
			{ once: true, signal: request.signal },
		);
		return token;
	}
	#canPlayPrepared() {
		const route = this.#preparedRoute;
		return (
			!route ||
			(route.output === this.#output &&
				route.output.epoch === route.epoch &&
				(this.#pendingStart
					? this.#hidden() && !this.#pendingStart.signal.aborted && !systemPaused(false)
					: !this.#hidden() && route.output.available === true))
		);
	}

	#output?: SharedOutput;
	#decoding?: SharedOutput;
	#decoded?: SharedTrack;
	#streaming = false;
	#agentStream = false;
	#browserOnly?: Track;
	#original?: Blob;
	#progress?: ReturnType<typeof setInterval>;
	sharedUnsaved = false;
	#paired?: { person: string; signal: AbortSignal };
	pairedWith(person: string) {
		return this.#paired?.person === person ? this.#paired.signal : undefined;
	}
	bindPort(person: string, connect: (receiver: AudioClient, permission: AbortSignal) => AbortSignal | undefined) {
		if (this.#paired) return;
		const permission = new AbortController();
		const { signal } = permission;
		const peer = connect(
			{
				prepare: () => !signal.aborted && this.receiver.prepare(),
				gesture: () => (signal.aborted ? undefined : this.receiver.gesture?.()),
				ready: (output) => (signal.aborted ? output.revoke() : this.receiver.ready(output)),
				closed: (output) => this.receiver.closed(output),
			},
			signal,
		);
		if (!peer || peer.aborted) {
			permission.abort();
			return;
		}
		this.#paired = { person, signal };
		const end = () => {
			if (signal.aborted) return;
			this.#paired = undefined;
			this.configureShared(person, false);
			permission.abort();
			this.#notify();
		};
		peer.addEventListener("abort", end, { signal });
		this.#notify();
		return end;
	}
	get sharedEnabled() {
		return this.#opted;
	}
	get sharedReady() {
		return !!this.#output;
	}
	get sharedPlaying() {
		return (!!this.#decoded || !!this.#getNative()) && this.phase === "playing";
	}
	beginRestore(person: string, signal: AbortSignal) {
		if (this.library || signal.aborted) return;
		if (this.#restoring || (this.#preparingFor && this.#preparingFor !== person)) this.cancelRestore();
		this.#restoring = signal;
	}
	cancelRestore(signal?: AbortSignal) {
		if (this.library || (signal && signal !== this.#restoring)) return;
		this.#restoring = undefined;
		this.#preparingFor = undefined;
		this.#opted = false;
		this.#closeFrame();
		this.#permission++;
		this.#revokeOutput();
	}
	configureShared(person: string, enabled: boolean) {
		if (!person || (this.library && !this.belongsTo(person))) return;
		if (!this.library) {
			if (this.#preparingFor && this.#preparingFor !== person) this.cancelRestore();
			this.#preparingFor = person;
		}
		if (this.#opted !== enabled) this.#permission++;
		this.#opted = enabled;
		if (enabled) this.#frame ??= NativeFrame.create();
		else {
			this.#revokeOutput();
			this.#closeFrame();
		}
	}
	readonly receiver: AudioClient = {
		prepare: () => {
			if (
				this.#hidden() ||
				!this.#opted ||
				(!this.library?.tracks.length && (!this.#preparingFor || !this.#restoring || this.#restoring.aborted))
			)
				return false;
			this.#arming = this.#permission;
			diag("music.prepare.start");
			return String(this.#permission);
		},
		gesture: () => {
			if (
				!this.#opted ||
				this.#arming !== this.#permission ||
				this.#hidden() ||
				typeof navigator === "undefined" ||
				navigator.userActivation?.isActive === false ||
				this.#warm ||
				this.phase === "playing" ||
				this.phase === "loading"
			)
				return;
			this.#cancelPending();
			const child = this.#frame?.createAudio();
			diag(child ? "music.prepare.child" : "music.prepare.frame-miss");
			const prepared = new PreparedAudio(child, () => {
				if (child && this.#spare === prepared) this.#bindNative();
			});
			this.#pendingAudio = prepared;
			return () => {
				if (this.#pendingAudio === prepared) this.#cancelPending();
			};
		},
		ready: (output) => {
			if (
				!this.#opted ||
				this.#arming !== this.#permission ||
				(!this.library && !this.#preparingFor) ||
				this.#hidden()
			) {
				this.#cancelPending();
				output.revoke();
				return;
			}
			this.#arming = undefined;
			const prepared = this.#pendingAudio;
			this.#pendingAudio = undefined;
			if (this.#output !== output) this.#revokeOutput();
			this.#spare?.dispose();
			this.#spare = prepared;
			this.#output = output;
			this.#bindNative();
			this.#notify();
		},
		closed: (output) => {
			if (this.#output !== output) return;
			this.#output = undefined;
			this.#cancelBind?.();
			this.#native?.route.dispose();
			if (this.#pendingStart) this.#blocked("Voice output ended.");
			this.#spare?.dispose();
			this.#spare = undefined;
			if (this.#preparedRoute?.output === output) {
				this.#preparedRoute = undefined;
				if (this.phase === "playing" || this.phase === "loading") this.#blocked("Voice output ended.");
			}
			if (this.#decoded || this.#decoding) this.#manualRoute("Voice output ended.");
			this.#notify();
		},
	};
	#revokeOutput() {
		this.#cancelPending();
		this.#arming = undefined;
		const old = this.#output;
		if (!old) return;
		this.receiver.closed(old);
		old.revoke();
	}
	#sharedHold?: number;
	get waitingForOutput() {
		return this.#sharedHold !== undefined || !!this.#hold;
	}
	#dropDecoded() {
		this.#cancelSwitch();
		this.#remotePause = undefined;
		this.#sharedHold = undefined;
		clearInterval(this.#progress);
		this.#decoding = undefined;
		const decoded = this.#decoded;
		this.#decoded = undefined;
		this.#agentStream = false;
		this.#streaming = false;
		this.#original = undefined;
		decoded?.dispose();
	}
	#manualRoute(reason: string) {
		const stream = this.#streaming ? this.track : undefined;
		const talk = this.phase === "talking";
		const blob = this.#original,
			request = this.#request;
		if (this.#decoded && this.phase !== "paused" && !talk)
			this.#resumeAt = this.#sharedHold ?? this.#decoded.position();
		this.#dropDecoded();
		if (blob && request && !request.signal.aborted) {
			if (this.#pendingStart) {
				this.#stop(this.#retain());
				this.#request = new AbortController();
			}
			this.#fetching = false;
			this.#manualStop = true;
			this.#cueMedia(blob, this.#request!);
		}
		if (talk) this.pause(true);
		else this.#blocked(reason);
		if (stream && this.track === stream) this.#browserOnly = stream;
	}
	#applyGain(track: SharedTrack) {
		const quiet = this.speech.enabled && this.speech.quiet;
		if (!track.gain?.(quiet ? 0.2 : 1)) track.quiet(quiet);
	}
	#pendingSwitch?: { request: AbortController; kind: SwitchKind; agent: boolean; owner?: () => boolean };
	#remotePause?: { key: object; revision: number; agent: boolean };
	#invalidateSwitch() {
		if (this.#pendingSwitch?.kind === "end") this.pause();
		else this.#cancelSwitch();
	}
	releaseRemote() {
		if (this.#pendingSwitch?.owner) this.#cancelSwitch();
		this.#remotePause = undefined;
	}
	#cancelSwitch() {
		const pending = this.#pendingSwitch;
		this.#pendingSwitch = undefined;
		pending?.request.abort();
		return pending?.kind === "end";
	}
	#switch(index: number, at: number, kind: SwitchKind, owner?: () => boolean) {
		const active = this.#decoded,
			output = this.#output,
			old = this.#request,
			target = this.queue.entries[index];
		const resume = kind === "resume",
			ended = kind === "end";
		if (
			!active ||
			!old ||
			!target?.flac ||
			!output?.stream ||
			!output.requestSwitch ||
			!this.#opted ||
			!this.#hidden() ||
			this.#gate ||
			this.waitingForOutput ||
			systemPaused(false) ||
			this.#pendingSwitch?.kind === "end"
		)
			return false;
		const revision = this.queue.revision;
		if (resume) {
			if (
				this.phase !== "paused" ||
				!this.#remotePause ||
				this.#remotePause.key !== this.mediaKey ||
				this.#remotePause.revision !== revision ||
				this.#pendingSwitch
			)
				return false;
		} else if (this.phase !== "playing" || this.#manualStop || (ended && this.#pendingSwitch)) return false;
		this.#cancelSwitch();
		const request = new AbortController();
		const { signal } = request;
		const intent = this.#intent,
			epoch = output.epoch;
		const agent = kind === "voice" || (resume ? !!this.#remotePause?.agent : this.#agentStream);
		let token: CommandStart | undefined;
		try {
			token = output.requestSwitch(active, signal, resume ? "resume" : ended);
		} catch {
			request.abort();
			return false;
		}
		if (!token || token.signal.aborted) {
			request.abort();
			return false;
		}
		const pending = { request, kind, agent, owner };
		this.#pendingSwitch = pending;
		const current = () =>
			this.#pendingSwitch === pending &&
			!signal.aborted &&
			!old.signal.aborted &&
			this.#decoded === active &&
			this.#output === output &&
			this.#intent === intent &&
			this.queue.revision === revision &&
			this.queue.entries[index] === target &&
			this.#hidden() &&
			epoch === output.epoch &&
			!this.waitingForOutput &&
			!systemPaused(false) &&
			(!owner || owner());
		const failed = () => {
			if (this.#pendingSwitch !== pending) return;
			this.#cancelSwitch();
			if (ended) {
				this.#stop(this.#retain());
				if (this.queue.revision === revision) this.queue.cue(index);
				this.#resumeAt = 0;
				this.#gate = "tap";
				this.#set("paused", "Track finished. Tap Play for the next track.");
			}
		};
		token.signal.addEventListener("abort", failed, { once: true, signal });
		if (ended) {
			clearInterval(this.#progress);
			this.#set("loading");
		}
		const run = async () => {
			let candidate: SharedTrack | undefined;
			try {
				const source = await streamSource(target, signal);
				if (!current() || at >= source.frames / source.sampleRate) return;
				candidate = await output.stream!(source, signal, token, at);
				if (!current()) return;
				this.#playShared(candidate, token, {
					at,
					commit: () => {
						token.signal.removeEventListener("abort", failed);
						this.#pendingSwitch = undefined;
						this.#remotePause = undefined;
						this.#request = request;
						this.#decoded = candidate;
						this.#streaming = true;
						this.#agentStream = agent;
						this.#original = undefined;
						clearInterval(this.#progress);
						this.#cancelNext();
						if (index !== this.queue.current || resume) this.#occurrence = undefined;
						if (index !== this.queue.current) this.queue.cue(index);
						old.abort();
					},
				});
			} finally {
				if (candidate && candidate !== this.#decoded) candidate.dispose();
				failed();
			}
		};
		void run().catch(failed);
		return true;
	}
	#playShared(track: SharedTrack, token?: CommandStart, swap?: { at: number; commit: () => void }) {
		if (this.#hidden() !== !!token) {
			if (swap) return;
			this.#manualRoute("Return to the foreground.");
			return;
		}
		const intent = this.#intent + 1;
		if (!swap) {
			this.#intent = intent;
			this.#manualStop = false;
			this.#remotePause = undefined;
		}
		const current = () => this.#decoded === track && intent === this.#intent && !this.#manualStop;
		this.#applyGain(track);
		const offset = swap?.at ?? (this.#resumeAt < track.duration ? this.#resumeAt : 0);
		const end = () => {
			if (!current()) return;
			if (this.#sharedHold !== undefined) {
				this.#manualRoute("Voice track ended during interruption.");
				return;
			}
			if (this.#pendingSwitch?.kind === "end" || this.#switch(this.queue.current + 1, 0, "end")) return;
			this.#resumeAt = 0;
			this.#occurrence = undefined;
			this.#dropDecoded();
			if (this.queue.entries[this.queue.current + 1]) this.#advance();
			else {
				this.queue.invalidate();
				this.#set("paused");
			}
		};
		const interrupt = (reason: OutputLoss = "interrupted") => {
			if (!current()) return;
			const message = {
				timeout: "Voice output recovery timed out.",
				closed: "Voice output closed.",
				drift: "Voice track moved during interruption.",
				ended: "Voice track ended during interruption.",
				blocked: "Voice output could not resume.",
				interrupted: "Shared music output interrupted.",
			};
			this.#manualRoute(message[reason]);
		};
		const hold = (waiting: boolean) => {
			if (!current() || waiting === (this.#sharedHold !== undefined)) return;
			if (waiting) this.#cancelSwitch();
			this.#sharedHold = waiting ? track.position() : undefined;
			this.#set("playing", waiting ? "Voice output paused. Waiting for system audio." : "");
		};
		try {
			if (!track.play(offset, end, interrupt, hold, token)) {
				interrupt();
				return;
			}
		} catch {
			interrupt();
			return;
		}
		if (swap) {
			this.#intent = intent;
			this.#manualStop = false;
			swap.commit();
		}
		if (!current()) return;
		this.#resumeAt = 0;
		this.#progress = setInterval(() => {
			if (current()) this.#progressCheckpoint();
		}, 5000);
		if (this.#sharedHold === undefined) this.#set("playing");
	}
	#away?: { since: number; returned?: number; duplex: boolean };
	#heldSeek?: number;
	#lastProgress = 0;
	#hold?: { started: number; position: number; wake: boolean; timer: ReturnType<typeof setInterval> };
	#clearHold() {
		clearInterval(this.#hold?.timer);
		this.#hold = undefined;
	}
	#grace?: ReturnType<typeof setTimeout>;
	#cancelRecovery() {
		this.#away = undefined;
		this.#clearHold();
		clearTimeout(this.#grace);
		this.#grace = undefined;
	}
	lifecycle = () => {
		if (this.#pendingSwitch && !this.#hidden()) this.#invalidateSwitch();

		this.#progressCheckpoint();
		if (this.#hidden() && this.#output?.native && !this.#native) {
			this.#cancelBind?.();
			this.#spare?.dispose();
			this.#spare = undefined;
		}

		this.#expire();
		if (this.phase === "loading" && !this.#canPlayPrepared())
			this.#blocked("Voice output changed during browser playback.");
		if (this.phase !== "playing" || !this.#audio || !this.#url) return;
		if (this.#hidden()) {
			if (!this.#away || this.#away.returned !== undefined) this.#away = { since: Date.now(), duplex: duplex() };
		} else if (this.#away) this.#away.returned ??= Date.now();
		const intent = this.#intent;
		queueMicrotask(() => {
			if (intent !== this.#intent) return;
			this.#routeChanged();
			if (!this.#hidden() && this.#hold) this.#away = undefined;
		});
	};
	#interrupted(reason = "Browser paused music.") {
		this.pause();
		this.#set("paused", `${reason} Tap Play when ready.`);
	}
	#outputUnavailable() {
		return this.#getNative()
			? this.#output === undefined || this.#output.epoch < 0 || systemPaused(false)
			: !!this.#hold || this.speech.suspended;
	}
	#waitForOutput(audio: HTMLAudioElement, state: string | undefined) {
		if (!this.#hold) {
			clearTimeout(this.#grace);
			this.#grace = undefined;
			const intent = this.#intent;
			this.#hold = {
				started: this.#away?.since ?? Date.now(),
				wake:
					state === "suspended" &&
					this.#away !== undefined &&
					!this.#away.duplex &&
					(Date.now() - this.#away.since <= suspensionWindowMs || this.#away.returned !== undefined),
				position: audio.currentTime,
				timer: setInterval(() => {
					if (this.#intent === intent && this.#hold) this.#routeChanged();
				}, 200),
			};
			this.#set("playing", "Browser output interrupted. Waiting for system audio.");
		}
		const hold = this.#hold;
		if (!hold) return;
		if (!this.#hidden()) this.#away = undefined;
		if (systemPaused()) {
			this.#blocked("System paused browser audio.");
			return;
		}
		if (state !== "suspended" || duplex()) hold.wake = false;
		const elapsed = Date.now() - hold.started;
		if (elapsed < 0 || elapsed >= outputHoldMs) {
			this.#blocked("Music output interruption timed out.");
			return;
		}
		if (Math.abs(audio.currentTime - hold.position) > driftSeconds) {
			this.#blocked("Track moved while output was interrupted.");
			return;
		}
		if (state === "running") {
			this.#clearHold();
			this.#set("playing");
			return;
		}
		if (!hold.wake || this.#hidden()) return;
		hold.wake = false;
		void this.speech.unlock().then(
			() => {
				if (this.#hold === hold) this.#routeChanged();
			},
			() => {
				if (this.#hold === hold && this.speech.state === "suspended")
					this.#blocked("Browser output could not resume.");
			},
		);
	}
	#routeChanged() {
		if (this.#getNative()) return;
		const audio = this.#audio;
		if (!audio || !this.#url || this.#manualStop || this.phase !== "playing") return;
		if (audio.ended) {
			if (this.#outputUnavailable()) this.#blocked("Track ended during interruption.");
			return;
		}
		if (audio.paused) {
			this.#interrupted();
			return;
		}
		const state = this.speech.state;
		if (this.#away?.returned !== undefined && Date.now() - this.#away.returned > returnGraceMs)
			this.#away = undefined;
		if (state === "closed") {
			this.#blocked("Music output closed.");
			return;
		}
		if (
			state === "interrupted" ||
			this.#hold ||
			(state === "suspended" && (this.#hidden() || this.#away !== undefined))
		) {
			this.#waitForOutput(audio, state);
			return;
		}
		if (!state || state === "running") {
			clearTimeout(this.#grace);
			this.#grace = undefined;
			return;
		}
		if (state !== "suspended") {
			this.#interrupted();
			return;
		}
		const intent = this.#intent;
		this.#grace ??= setTimeout(() => {
			this.#grace = undefined;
			if (!this.#hold && intent === this.#intent && this.phase === "playing" && this.speech.suspended)
				this.#blocked("Music output suspended.");
		}, 300);
	}
	duckUnsaved = false;
	configureDucking(person: string, wanted: boolean) {
		if (!this.belongsTo(person) || !this.library?.tracks.length) return;
		if (!wanted) {
			if (this.speech.enabled || this.speech.message) this.speech.disable();
			return;
		}
		if (this.phase !== "playing" && this.phase !== "loading" && !this.speech.enabled) this.speech.enable(true);
	}
	toggleSpeech() {
		if (this.speech.enabled) this.speech.disable();
		else if (this.phase !== "playing" && this.phase !== "loading") this.speech.enable();
	}
	queue = new Queue();
	phase: Phase = "idle";
	error = "";
	#revision = 0;
	#listeners = new Set<() => void>();
	#request?: AbortController;
	#url?: string;
	#audio?: HTMLAudioElement;
	#intent = 0;
	#generation = 0;
	#manualStop = false;
	#owner?: string;

	snapshot = () => this.#revision;
	subscribe = (fn: () => void) => {
		this.#listeners.add(fn);
		return () => {
			this.#listeners.delete(fn);
		};
	};
	#set(phase: Phase, error = "") {
		if (this.phase !== phase) diag(`music.player.phase.${phase}`);
		this.phase = phase;
		if (phase === "playing" && !this.waitingForOutput) {
			this.#occurrence ??= {};
			this.#spare?.claimPause();
		}
		if (phase !== "loading") this.#clearDeadline();
		if (phase === "playing" && !this.waitingForOutput) this.#prepareNext();
		this.error = error;
		this.checkpoint();
		this.#notify();
	}
	#notify() {
		this.#revision++;
		for (const fn of this.#listeners) fn();
	}
	get track(): Track | undefined {
		return this.queue.track;
	}
	get generation() {
		return this.#generation;
	}
	belongsTo(person: string) {
		return this.#owner === person;
	}
	queueMessage = "";
	#journal?: QueueJournal;
	#restored?: Track;
	#resumeAt = 0;
	#lastCheckpoint = 0;
	#progressListeners = new Set<() => void>();
	observePosition(fn: () => void) {
		this.#progressListeners.add(fn);
		return () => {
			this.#progressListeners.delete(fn);
		};
	}
	#progressCheckpoint() {
		const before = this.#revision;
		this.checkpoint();
		if (before === this.#revision && this.phase === "playing" && !this.waitingForOutput) {
			for (const fn of this.#progressListeners) fn();
		}
	}
	checkpoint = () => {
		const audio = this.#audio;
		if (
			audio &&
			this.#url &&
			this.phase === "playing" &&
			!audio.paused &&
			!audio.ended &&
			!this.#outputUnavailable() &&
			Number.isFinite(audio.currentTime)
		)
			this.#lastProgress = audio.currentTime;
		if (this.#journal) this.#journal.checkpoint(this.queue, this.position);
	};
	get position() {
		const audio = this.#audio;
		const seconds =
			this.#heldSeek ??
			this.#hold?.position ??
			this.#sharedHold ??
			(this.#decoded
				? this.phase === "paused" || this.phase === "talking"
					? this.#resumeAt
					: this.#decoded.position()
				: this.#resumeAt || (audio && !audio.ended && this.#url ? audio.currentTime : 0));
		return Number.isFinite(seconds) && seconds >= 0 ? seconds : 0;
	}
	get duration() {
		const length = this.#decoded?.duration ?? (this.#url ? this.#audio?.duration : undefined);
		return length && Number.isFinite(length) && length > 0 ? length : 0;
	}
	get seekToken() {
		return this.#intent;
	}
	get seekable() {
		return (
			!!this.duration &&
			!this.waitingForOutput &&
			!this.#fetching &&
			!!this.track &&
			(this.phase === "playing" || this.phase === "paused" || this.phase === "talking")
		);
	}
	seek(seconds: number, token: number) {
		if (
			token !== this.#intent ||
			!Number.isFinite(seconds) ||
			!this.seekable ||
			(this.#hidden() && !this.#getNative()) ||
			systemPaused(false)
		)
			return false;
		this.#cancelSwitch();
		const target = Math.max(0, Math.min(seconds, this.duration - 0.01));
		const decoded = this.#decoded;
		if (decoded) {
			if (this.phase === "playing") {
				if (this.#output?.available !== true) return false;
				++this.#intent;
				clearInterval(this.#progress);
				decoded.pause();
				this.#resumeAt = target;
				this.#playShared(decoded);
				return this.phase === "playing";
			}
			this.#resumeAt = target;
		} else {
			const audio = this.#audio;
			if (
				!audio ||
				!this.#url ||
				(this.phase === "playing" && (audio.paused || audio.ended || this.#outputUnavailable()))
			)
				return false;
			try {
				audio.currentTime = target;
			} catch {
				return false;
			}
			this.#heldSeek = undefined;
			this.#resumeAt = 0;
		}
		this.checkpoint();
		this.#notify();
		return true;
	}
	#occurrence?: object;
	get mediaKey() {
		return this.#occurrence ? this.#request : undefined;
	}
	get mediaClaim() {
		return this.#occurrence;
	}
	remote(
		key: object,
		action: "play" | "pause" | "stop" | "next" | "previous" | "forward" | "backward" | "seek",
		seconds?: number,
		owner?: () => boolean,
	) {
		if (!key || key !== this.mediaKey || !this.track) {
			diag("music.controls.stale");
			return;
		}
		if (action === "pause" || action === "stop") {
			const allow =
				action === "pause" &&
				!!this.track.flac &&
				!!this.#output?.requestSwitch &&
				this.phase === "playing" &&
				!this.waitingForOutput &&
				!!this.#decoded &&
				!systemPaused(false);
			const agent = this.#agentStream;
			if (this.phase === "playing" || this.phase === "loading" || this.#pendingSwitch || action === "stop") {
				this.pause(false, allow);
				if (allow && key === this.mediaKey) this.#remotePause = { key, revision: this.queue.revision, agent };
				if (this.#hidden()) this.#set("paused", "Paused by system media controls.");
			}
			return;
		}
		if (
			this.#gate ||
			this.waitingForOutput ||
			this.phase === "loading" ||
			this.phase === "error" ||
			systemPaused(false)
		)
			return;
		if (action === "forward" || action === "backward") {
			if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return;
			seconds = this.position + (action === "forward" ? seconds : -seconds);
			action = "seek";
		}
		if (this.#getNative()) {
			if (!owner?.() || this.#outputUnavailable()) return;
			if (action === "play") {
				if (this.phase === "paused") void this.#start();
				return;
			}
			if (action === "seek") {
				if (seconds !== undefined) this.seek(seconds, this.seekToken);
				return;
			}
			if (this.phase === "playing") this.#nextNative(this.queue.current + (action === "next" ? 1 : -1));
			return;
		}
		if (this.#hidden()) {
			if (action === "play") this.#switch(this.queue.current, this.#resumeAt, "resume", owner);
			else if (action === "seek") {
				if (!this.#decoded || !this.seekable || seconds === undefined || !Number.isFinite(seconds)) return;
				const at = Math.max(0, Math.min(seconds, this.duration - 0.01));
				if (this.phase === "playing") this.#switch(this.queue.current, at, "media", owner);
				else if (this.phase === "paused" && this.#remotePause?.key === key) {
					this.#cancelSwitch();
					this.#resumeAt = at;
					this.checkpoint();
					this.#notify();
				}
			} else this.#switch(this.queue.current + (action === "next" ? 1 : -1), 0, "media", owner);
			return;
		}
		if (action === "seek") {
			if (seconds !== undefined) this.seek(seconds, this.seekToken);
			return;
		}
		if (
			systemPaused(false) ||
			(this.phase === "playing" &&
				(this.#decoded ? this.#output?.available !== true : this.#audio?.paused || this.#outputUnavailable()))
		)
			return;
		if (action === "play") {
			if (this.phase === "paused" || this.phase === "talking") void this.#start();
			return;
		}
		this.execute({ cmd: action });
	}
	connect(person: string, source: Library, generation: number, store?: QueueStore, restore?: AbortSignal) {
		if (generation !== this.#generation || this.library || (!source.tracks.length && !source.refresh)) {
			source.dispose?.();
			return;
		}
		if (
			!source.remembered ||
			!restore ||
			restore.aborted ||
			restore !== this.#restoring ||
			this.#preparingFor !== person
		)
			this.cancelRestore();
		this.#preparingFor = undefined;
		this.#restoring = undefined;
		this.#generation++;
		this.#owner = person;
		this.library = source;
		if (source.remembered) {
			try {
				if (!store) throw Error();
				const saved = store.initial ? restoreQueue(store.initial, source.tracks) : undefined;
				if (saved) {
					this.queue.restore(saved.entries, saved.cue);
					this.#restored = this.track;
					this.#resumeAt = saved.seconds;
				}
				const journal: QueueJournal = new QueueJournal(store, this.queue, this.#resumeAt, (message) => {
					if (this.#journal !== journal) return;
					this.queueMessage = message;
					this.#notify();
				});
				this.#journal = journal;
				this.queueMessage = saved
					? `Queue restored${this.#resumeAt ? ` · ${this.#resumeAt}s` : ""}.`
					: "Queue saves in this browser.";
				if (saved?.missing) journal.checkpoint(this.queue, this.#resumeAt, true);
			} catch {
				this.queueMessage = "Queue storage unavailable. Changes are for this visit only.";
			}
		}
		this.#set(this.track ? "paused" : "idle");
	}
	refreshing = false;
	refreshMessage = "";
	refresh = async () => {
		const source = this.library;
		if (!source?.refresh || this.refreshing) return;
		this.refreshing = true;
		this.refreshMessage = "";
		this.#set(source.tracks.length ? this.phase : "loading", this.error);
		try {
			const tracks = await source.refresh();
			if (this.library !== source) return;
			const previous = this.track;
			const empty = !source.tracks.length;
			source.tracks = tracks;
			this.#invalidateSwitch();
			this.#remotePause = undefined;
			this.queue.reconcile(tracks);
			if (previous && !this.track) {
				this.#resumeAt = 0;
				this.#stop();
			}
			this.refreshMessage = tracks.length ? "Library refreshed." : "No supported audio yet.";
			if (empty || !tracks.length || (previous && !this.track))
				this.#set("idle", tracks.length ? "" : this.refreshMessage);
		} catch (error) {
			if (this.library !== source) return;
			this.refreshMessage =
				error instanceof Expired
					? "Dropbox authorization expired. Disconnect, then authorize Dropbox again."
					: "Could not refresh. Retry or reconnect Dropbox.";
			if (!source.tracks.length) this.#set("error", this.refreshMessage);
		} finally {
			if (this.library === source) {
				this.refreshing = false;
				this.#set(this.phase, this.error);
			}
		}
	};
	#ahead?: NextFile;
	#timer?: ReturnType<typeof setTimeout>;
	#deadline = 0;
	#fetching = false;
	#clearDeadline() {
		clearTimeout(this.#timer);
		this.#deadline = 0;
	}
	#expire = () => {
		if (this.#deadline && Date.now() >= this.#deadline && this.phase === "loading") {
			if (this.#fetching) {
				this.#stop();
				this.#set("error", "Loading timed out. Tap Retry.");
			} else {
				this.pause();
				this.#set("paused", "Playback delayed. Tap Play to continue.");
			}
			return true;
		}
		return false;
	};
	#watch(ms: number) {
		this.#clearDeadline();
		this.#deadline = Date.now() + ms;
		this.#timer = setTimeout(this.#expire, ms);
	}
	#cancelNext() {
		this.#ahead?.request.abort();
		this.#ahead = undefined;
	}
	#prepareNext() {
		const next = this.queue.entries[this.queue.current + 1];
		if (this.#streaming || next?.flac) {
			this.#cancelNext();
			return;
		}
		if (this.#ahead?.track === next) return;
		this.#cancelNext();
		if (next) this.#ahead = new NextFile(next);
	}
	#stop(keepElement = false, ended = false) {
		this.#restored = undefined;
		this.#browserOnly = undefined;
		this.#pendingStart = undefined;
		this.#occurrence = undefined;
		this.#heldSeek = undefined;
		this.#lastProgress = 0;
		this.#preparedRoute = undefined;
		if (this.#gate !== "tap") this.#gate = undefined;
		this.#dropDecoded();
		this.#cancelNext();
		this.#clearDeadline();
		this.#fetching = false;
		this.#cancelRecovery();
		++this.#intent;
		this.#request?.abort();
		this.#request = undefined;
		const audio = this.#audio;
		if (!keepElement) {
			this.#warm = false;
			this.#audio = undefined;
			this.speech.detach();
		}
		if (audio) {
			audio.onloadedmetadata =
				audio.ontimeupdate =
				audio.onended =
				audio.onerror =
				audio.onpause =
				audio.onplaying =
					null;
			if (keepElement && ended) return;
			audio.pause();
			audio.removeAttribute("src");
			audio.load();
		}
		if (this.#url?.startsWith("blob:")) URL.revokeObjectURL(this.#url);
		this.#url = undefined;
	}
	#warm = false;
	#gate?: "tap" | { output?: SharedOutput; epoch?: number; blob?: Blob };
	#hidden() {
		return typeof document !== "undefined" && document.visibilityState === "hidden";
	}
	#retain() {
		return this.#warm && (!!this.#getNative() || !this.speech.state || this.speech.enabled);
	}
	#blocked(reason: string) {
		this.pause();
		this.#gate = "tap";
		this.#set("paused", `${reason} ${this.#hidden() ? "Return to Pi and tap Play." : "Tap Play when ready."}`);
	}
	disconnect = () => {
		this.checkpoint();
		this.#journal = undefined;
		this.queueMessage = "";
		this.#resumeAt = 0;
		this.#gate = undefined;
		this.#manualStop = false;
		this.#generation++;
		this.#permission++;
		this.#preparingFor = undefined;
		this.#restoring = undefined;
		this.#opted = false;
		this.sharedUnsaved = false;
		this.#stop();
		this.#revokeOutput();
		this.#closeFrame();
		this.speech.dispose();
		const previous = this.library;
		this.library = undefined;
		this.refreshing = false;
		this.refreshMessage = "";
		this.queue = new Queue();
		this.#owner = undefined;
		this.duckUnsaved = false;
		this.#set("idle");
		previous?.dispose?.();
	};

	queueState() {
		return {
			revision: this.queue.revision,
			total: this.queue.entries.length,
			current: this.queue.current,
			phase: this.waitingForOutput ? ("paused" as const) : this.phase,
			...(this.waitingForOutput ? { waitingForOutput: true } : {}),
			...(this.#gate && this.track ? { needsTap: true } : {}),
		};
	}
	#agentStart?: number;
	control = (command: Command): string => {
		diag(`music.access.take.${command.cmd}`);
		const before = this.#intent;
		const result = this.#execute(command, true);
		diag("error" in result ? "music.access.reply.rejected" : "music.access.reply.accepted");
		if (this.#intent !== before) {
			if (this.phase === "loading") this.#agentStart = this.#intent;
			else if (this.#streaming && this.phase === "playing") this.#agentStream = true;
		}
		return JSON.stringify(result);
	};
	revokeAccess = () => {
		diag("music.access.revoke");
		if (this.#pendingSwitch?.agent && !this.#agentStream) this.#cancelSwitch();
		if (this.#remotePause?.agent) this.#remotePause = undefined;
		if (this.#getNative() && this.#agentStream) {
			this.#resumeAt = this.position;
			this.#stop();
			this.#gate = "tap";
			this.#set("paused");
		}
		if (this.#agentStream || (this.phase === "loading" && this.#agentStart === this.#intent)) this.pause();
		this.#agentStart = undefined;
	};
	execute(command: Command): object {
		return this.#execute(command, false);
	}
	#execute(command: Command, authorized: boolean): object {
		const tracks = this.library?.tracks;
		if (!tracks?.length) return { error: "unavailable" };
		const { cmd } = command;
		const hidden = authorized && !!this.#output && this.#hidden();
		if (hidden && (cmd === "next" || cmd === "previous") && this.phase === "playing" && this.#getNative()) {
			const index = this.queue.current + (cmd === "next" ? 1 : -1);
			if (!this.queue.entries[index]?.flac || this.#outputUnavailable()) return { error: "unavailable" };
			void this.select(index, false, 0, true);
			return { accepted: true };
		}
		if (hidden && (cmd === "next" || cmd === "previous") && this.phase === "playing")
			return this.#switch(this.queue.current + (cmd === "next" ? 1 : -1), 0, "voice")
				? { accepted: true }
				: { error: "unavailable" };
		if (hidden && this.#manualStop && (cmd === "play" || cmd === "resume" || cmd === "start"))
			return { error: "unavailable" };
		if (
			hidden &&
			(this.phase === "playing" || this.phase === "loading") &&
			(cmd === "start" || cmd === "next" || cmd === "previous" || (cmd === "play" && command.query !== undefined))
		)
			return { error: "unavailable" };
		switch (cmd) {
			case "search":
				return discover(tracks, command.search ?? {});
			case "inspect":
				return { ...this.queueState(), ...this.queue.inspect(command.offset, command.limit) };
			case "clear":
			case "remove":
			case "move":
			case "replace":
			case "append":
			case "insertNext": {
				const error = this.queue.edit(command, tracks);
				if (error) return { error };
				if (this.#pendingStart && this.track) this.pause();
				else this.#invalidateSwitch();
				this.#remotePause = undefined;
				if (this.queue.current < 0) {
					this.#resumeAt = 0;
					this.#stop(cmd !== "clear" && this.#retain());
					this.#set("idle");
				} else this.#set(this.phase, this.error);
				return this.queueState();
			}
			case "start": {
				if (command.revision !== this.queue.revision) return { error: "stale" };
				const position = command.position ?? 0;
				if (!this.queue.entries[position]) return { error: "invalid" };
				void this.select(position, false, 0, hidden);
				return this.queueState();
			}
			case "pause":
			case "talk": {
				if (!this.track || (cmd === "talk" && this.phase !== "playing" && this.phase !== "loading"))
					return { error: "unavailable" };
				this.pause(cmd === "talk");
				break;
			}
			case "resume": {
				if (!this.track || (this.phase !== "talking" && this.phase !== "paused")) return { error: "unavailable" };
				void this.#start(false, hidden && this.track === this.#restored);
				break;
			}
			case "play": {
				const { query } = command;
				if (query !== undefined) {
					const text = query.trim();
					if (!text || text.length > 100) return { error: "invalid" };
					const exact = tracks.filter((t) => t.title.toLowerCase() === text.toLowerCase());
					const matches = exact.length
						? exact
						: filterTracks(tracks, { text }).filter((track) =>
								[track.title, track.filename].some((label) =>
									label?.toLowerCase().includes(text.toLowerCase()),
								),
							);
					if (matches.length !== 1) return { error: matches.length ? "ambiguous" : "no_match" };
					this.playOnly(matches[0], hidden);
				} else {
					if (!this.queue.entries.length) return { error: "unavailable" };
					if (this.phase !== "playing" && this.phase !== "loading") void this.#start(false, hidden);
				}
				break;
			}
			case "next":
			case "previous": {
				if (!this.track) return { error: "unavailable" };
				const index = this.queue.current + (cmd === "next" ? 1 : -1);
				if (!this.queue.entries[index]) return { error: "unavailable" };
				if (this.phase === "talking" || this.phase === "paused") {
					this.#stop(this.#retain());
					this.queue.cue(index);
					this.#resumeAt = 0;
					this.#set(this.phase);
				} else void this.select(index);
				break;
			}
			default:
				return { error: "invalid" };
		}
		return { accepted: true };
	}
	playOnly(track: Track, explicit = false) {
		const response = this.execute({ cmd: "replace", ids: [track.id] });
		if (!("error" in response)) void this.select(0, false, 0, explicit);
	}
	#nextNative(index: number) {
		const native = this.#getNative(),
			file = this.queue.entries[index]?.flac;
		if (
			!native ||
			!file ||
			this.#manualStop ||
			this.#gate ||
			this.#outputUnavailable() ||
			!this.#frame ||
			!this.#warm
		)
			return false;
		const agent = this.#agentStream;
		if (!this.queue.cue(index)) return false;
		this.#stop(true);
		this.#resumeAt = 0;
		const request = new AbortController();
		this.#request = request;
		this.#agentStream = agent;
		try {
			this.#openNative(file, request, native.audio);
		} catch (error) {
			this.#fail(error);
		}
		return true;
	}
	#openNative(file: NonNullable<Track["flac"]>, request: AbortController, audio: HTMLAudioElement) {
		if (!this.#frame || this.#native?.audio !== audio || this.#native.route.signal.aborted)
			throw Error("Output closed");
		this.#fetching = false;
		this.#audio = audio;
		this.#url = this.#frame.open(file, request.signal, audio, () => {
			if (this.#request !== request) return;
			this.#resumeAt = this.#lastProgress;
			this.#stop();
			this.#set("error", "Could not seek to a playable FLAC frame.");
		});
		this.#listen(audio, request);
		void this.#start();
	}
	#advance() {
		const next = this.queue.current + 1;
		if (!this.#hidden()) {
			void this.select(next, true);
			return;
		}
		this.#stop(this.#retain());
		this.#resumeAt = 0;
		this.queue.cue(next);
		this.#gate = "tap";
		this.#set("paused", "Track finished in background. Tap Play for the next track.");
	}
	#canRetryCue() {
		const gate = this.#gate;
		return (
			gate &&
			gate !== "tap" &&
			!this.#hidden() &&
			!systemPaused(false) &&
			gate.output === this.#output &&
			(!gate.output || (gate.output.available && gate.epoch === gate.output.epoch))
		);
	}
	async select(index: number, advance = false, offset = 0, explicit = false) {
		const cached = index === this.queue.current && this.#gate && this.#gate !== "tap" ? this.#gate.blob : undefined;
		if (!this.queue.cue(index)) return;
		this.#resumeAt = offset;
		const track = this.queue.track;
		const next = this.#ahead?.track === track ? this.#ahead : undefined;
		if (next) this.#ahead = undefined;
		if (this.#gate && !this.#hidden() && !this.#canRetryCue()) this.#gate = "tap";
		if (
			this.#gate &&
			this.#gate !== "tap" &&
			this.#hidden() &&
			(this.#gate.output !== this.#output || this.#gate.epoch !== this.#output?.epoch)
		)
			explicit = false;
		if (!track.flac && this.#native) {
			this.#stop();
			this.#native.route.dispose();
		}
		const outputAtStart =
			this.#browserOnly !== track && this.#gate !== "tap" && (!this.#hidden() || explicit)
				? this.#output
				: undefined;
		this.#stop(this.#retain() || (!outputAtStart && advance), !outputAtStart && advance);
		const request = next?.request ?? new AbortController();
		this.#request = request;
		const token =
			explicit && outputAtStart && this.#hidden() ? this.#requestStart(outputAtStart, request) : undefined;
		const candidate = token || !this.#hidden() ? outputAtStart : undefined;
		const epoch = candidate?.epoch;
		const revision = this.queue.revision;
		const changed = () =>
			candidate !== this.#output ||
			candidate?.epoch !== epoch ||
			this.#hidden() !== !!token ||
			(token && (token.signal.aborted || revision !== this.queue.revision || systemPaused(false)));
		if (!token && !this.#gate && (!this.#warm || this.#output) && this.#hidden())
			this.#gate = { output: this.#output, epoch: this.#output?.epoch };
		this.#fetching = true;
		this.#set("loading");
		this.#watch(45000);
		try {
			if (track.flac && candidate?.native && !this.#gate) {
				const native = this.#native,
					allow = candidate.usePrepared;
				if (
					!native ||
					native.route.signal.aborted ||
					changed() ||
					(token && !allow?.call(candidate, request.signal, token))
				) {
					diag(
						!native
							? "music.player.unprepared.absent"
							: native.route.signal.aborted
								? "music.player.unprepared.aborted"
								: "music.player.unprepared.stale",
					);
					if (!request.signal.aborted) this.#blocked("Native music output not prepared.");
					return;
				}
				this.#agentStream = explicit;
				diag("music.player.native");
				this.#openNative(track.flac, request, native.audio);
				return;
			}
			let loaded = cached ?? next?.ready;
			if (track.flac && candidate?.stream && !this.#gate && track.flac.size <= 256 * 1024) {
				loaded ??= await track.load(request.signal);
				if (request.signal.aborted || this.#expire()) return;
			}
			const stream =
				track.flac &&
				(!loaded
					? track.flac.size > 256 * 1024
					: candidate?.stream && wouldExceedPCM(await loaded.slice(0, 42).arrayBuffer(), candidate.sampleRate));
			if (request.signal.aborted || this.#expire()) return;
			if (stream && track.flac) {
				if (candidate?.stream && !this.#gate) {
					this.#decoding = candidate;
					this.#streaming = true;
					if (changed()) return this.#manualRoute("Voice output changed during stream setup.");
					const source = await streamSource(track, request.signal, loaded);
					if (request.signal.aborted || this.#expire()) return;
					if (changed()) return this.#manualRoute("Voice output changed during stream setup.");
					const at = this.#resumeAt < source.frames / source.sampleRate ? this.#resumeAt : 0;
					const handle = await candidate.stream(
						source,
						request.signal,
						token,
						at,
						!token && this.#spare?.claimPause(),
					);
					if (request.signal.aborted || this.#expire() || this.#decoding !== candidate) {
						handle.dispose();
						return;
					}
					if (changed()) {
						handle.dispose();
						return this.#manualRoute("Voice output changed during stream setup.");
					}
					this.#decoding = undefined;
					this.#fetching = false;
					this.#decoded = handle;
					this.#pendingStart = undefined;
					this.#agentStream = this.#agentStart === this.#intent;
					this.#playShared(handle, token);
					return;
				}
				if (this.#gate && this.#hidden()) {
					this.#fetching = false;
					this.queue.invalidate();
					this.#set("paused", "Track cued in background. Return to Pi and tap Play.");
					return;
				}
			}
			const blob = loaded ?? (await (next ? next.pending : track.load(request.signal)));
			if (request.signal.aborted || this.#expire()) return;
			if (!blob?.size || blob.size > limit) throw Error("size");
			if (candidate && changed()) {
				this.#fetching = false;
				this.#cueMedia(blob, request);
				this.#blocked(
					candidate !== this.#output ? "Voice output ended during load." : "Voice output changed during load.",
				);
				return;
			}
			const output = candidate === this.#output ? candidate : undefined;
			if (output && !this.#gate) {
				this.#decoding = output;
				this.#original = blob;
				const result = await decodeShared(
					output,
					blob,
					request.signal,
					epoch!,
					token,
					() => this.#spare?.claimPause() === true,
				).catch(() => ({
					browser: false,
					reason: "Could not read audio for Voice output.",
				}));
				if (request.signal.aborted || this.#decoding !== output || this.#expire()) {
					if ("dispose" in result) result.dispose();
					return;
				}
				this.#decoding = undefined;
				if (changed()) {
					if ("dispose" in result) result.dispose();
					this.#manualRoute("Voice output changed during decode.");
					return;
				}
				if ("reason" in result) {
					const prepared = result.browser ? this.#fallback(output, request.signal, token) : undefined;
					if (request.signal.aborted) return;
					if (!prepared) {
						this.#manualRoute(
							!token && !output.available ? "Voice output unavailable or suspended." : result.reason,
						);
						return;
					}
					this.#original = undefined;
					this.#audio = prepared;
					this.#fetching = false;
					this.#preparedRoute = { output, epoch: output.epoch, reason: result.reason };
					this.#cueMedia(blob, request);
					await this.#start();
					return;
				}
				this.#fetching = false;
				this.#decoded = result;
				this.#pendingStart = undefined;
				this.#agentStream = this.#agentStart === this.#intent;
				this.#playShared(result, token);
				return;
			}
			this.#fetching = false;
			this.#cueMedia(blob, request);
			if (this.#gate && this.#gate !== "tap") {
				this.#gate.blob = blob;
				this.queue.invalidate();
				this.#set("paused", "Track cued in background. Return to Pi and tap Play or ask to play again.");
				return;
			}
			await this.#start();
		} catch (error) {
			if (request.signal.aborted) return;
			if (this.#streaming) {
				this.#manualRoute("Cannot stream FLAC on this output.");
				return;
			}
			this.#fail(error);
		}
	}
	#fallback(output: SharedOutput, signal: AbortSignal, token?: CommandStart) {
		if (token) {
			const allow = output.usePrepared;
			if (!this.speech.canAttachWithoutOpening || !allow?.call(output, signal, token)) return;
		} else if (!output.available) return;
		return this.#warm ? this.#audio : this.#spare?.take();
	}
	#cueMedia(blob: Blob, request: AbortController) {
		if (this.#url) URL.revokeObjectURL(this.#url);
		this.#url = URL.createObjectURL(
			new Blob([blob], { type: blob.type.startsWith("audio/") ? blob.type : "application/octet-stream" }),
		);
		const audio = this.#audio ?? new Audio();
		this.#audio = audio;
		this.#listen(audio, request);
	}
	#listen(audio: HTMLAudioElement, request: AbortController) {
		audio.ontimeupdate = () => {
			if (!request.signal.aborted && this.phase === "playing" && Date.now() - this.#lastCheckpoint >= 5000) {
				this.#lastCheckpoint = Date.now();
				this.#progressCheckpoint();
			}
			if (!request.signal.aborted && this.#outputUnavailable()) this.#routeChanged();
		};
		audio.onended = () => {
			if (
				request.signal.aborted ||
				this.#audio !== audio ||
				this.#manualStop ||
				audio.ended === false ||
				this.phase === "loading"
			)
				return;
			if (this.#outputUnavailable()) {
				this.#blocked("Track ended during interruption.");
				return;
			}
			if (this.#nextNative(this.queue.current + 1)) return;
			if (this.queue.entries[this.queue.current + 1]) this.#advance();
			else {
				this.#occurrence = undefined;
				this.#set("paused");
			}
		};
		audio.onerror = () => {
			if (!request.signal.aborted && this.#audio === audio && audio.error !== null) this.#fail();
		};
		audio.onpause = () => {
			if (this.#pendingStart && this.#audio === audio && audio.paused && !request.signal.aborted) {
				this.#blocked("Browser paused music.");
				return;
			}
			if (!request.signal.aborted && this.#audio === audio && audio.paused && this.phase === "playing") {
				if (!this.#manualStop && audio.ended && this.#outputUnavailable()) {
					this.#blocked("Track ended during interruption.");
					return;
				}
				if (!this.#manualStop && audio.ended === false) {
					if (this.#getNative()) {
						this.pause();
						return;
					}
					this.#interrupted();
					return;
				}
				if (!this.#manualStop) this.queue.invalidate();
				this.#set("paused");
			}
		};
		audio.onplaying = () => {
			if (request.signal.aborted || this.#audio !== audio || audio.paused || this.#expire()) return;
			if (this.#manualStop || this.#gate) audio.pause();
			else if (this.#pendingStart) return;
			else if (this.phase === "loading" && !this.#canPlayPrepared())
				this.#blocked("Voice output changed during browser playback.");
			else if (this.#hold) this.#routeChanged();
			else if (!this.speech.suspended) this.#set("playing");
		};
		audio.onloadedmetadata = () => {
			if (request.signal.aborted || this.#audio !== audio) return;
			if (!this.#resumeAt) {
				this.#notify();
				return;
			}
			const time = this.#resumeAt;
			this.#resumeAt = 0;
			if (time < audio.duration)
				try {
					audio.currentTime = time;
				} catch {
					this.queueMessage = "Could not seek to saved position.";
				}
			this.#notify();
		};
		audio.src = this.#url!;
	}
	#fail(error?: unknown) {
		this.#stop();
		this.#set(
			"error",
			error instanceof Expired
				? "Dropbox authorization expired. Disconnect, then authorize Dropbox again."
				: "Unable to play. Retry or reconnect your library.",
		);
	}
	play = () => this.#start(true);
	async #start(tapped = false, explicit = false) {
		if (this.#fetching) return;
		if (explicit && this.#warm && this.#audio?.ended && !this.#gate)
			return this.select(this.queue.current, false, 0, true);
		if (!tapped && this.#gate && this.#gate !== "tap") {
			if (explicit && this.#output && this.#gate.output === this.#output && this.#gate.epoch === this.#output.epoch)
				return this.select(this.queue.current, false, this.position, true);
			if (!this.#canRetryCue()) return;
			if (this.#output) return this.select(this.queue.current, false, this.position);
			this.#gate = undefined;
		}
		if (this.#decoded) {
			this.#playShared(this.#decoded);
			return;
		}
		const audio = this.#audio;
		if (!audio || !this.#url) {
			if (this.#gate && !tapped) return;
			if (tapped && !this.#hidden()) this.#gate = undefined;
			return this.select(Math.max(0, this.queue.current), false, this.#resumeAt, explicit);
		}
		if (!tapped && (this.#gate || (!this.#warm && this.#hidden() && !this.#pendingStart))) {
			this.#blocked(this.#hidden() ? "Track cued in background." : "Manual Play required.");
			return;
		}
		if (this.#heldSeek !== undefined) {
			try {
				audio.currentTime = this.#heldSeek;
				this.#heldSeek = undefined;
			} catch {
				this.#blocked("Browser could not restore the playhead.");
				return;
			}
		}
		if (tapped) {
			this.#gate = undefined;
			this.#preparedRoute = undefined;
		}
		if (!this.#canPlayPrepared()) {
			this.#blocked("Voice output changed before browser playback.");
			return;
		}
		this.#manualStop = false;
		const trace = captureDiagnostics();
		const agent = this.#agentStart === this.#intent;
		const intent = ++this.#intent;
		const start = this.#pendingStart;
		if (agent) this.#agentStart = intent;
		this.#set("loading");
		this.#watch(8000);
		try {
			try {
				if (!this.#getNative()) this.speech.attach(audio);
			} catch {
				this.speech.dispose();
				this.#stop();
				this.#set("error", "Speech ducking unavailable. Retry without it.");
				return;
			}
			if (this.#getNative()) {
				await audio.play();
				trace("music.player.native.resolved");
			} else if (tapped && this.speech.state === "suspended") {
				await Promise.all([this.speech.unlock(), audio.play()]);
			} else {
				if (this.speech.suspended) {
					if (duplex() || systemPaused() || this.#hidden()) {
						this.#blocked("Browser output suspended.");
						return;
					}
					await this.speech.unlock();
					if (this.#intent !== intent || this.#expire()) return;
					if (this.#hidden() || !this.#canPlayPrepared()) {
						this.#blocked("Voice output changed before browser playback.");
						return;
					}
				}
				await audio.play();
				if (start && this.#intent !== intent && this.#audio !== audio && !audio.paused) audio.pause();
			}
			if (this.#intent === intent && !this.#expire()) {
				if (!this.#canPlayPrepared() || (this.#pendingStart && !this.#pendingStart.finish()))
					this.#blocked("Voice output changed during browser playback.");
				else if (this.#hold) this.#routeChanged();
				else if (audio.paused) this.#interrupted();
				else if (!this.#getNative() && this.speech.suspended)
					this.#blocked(
						this.speech.state === "interrupted" ? "Music output interrupted." : "Music output suspended.",
					);
				else {
					this.#pendingStart = undefined;
					if (this.#getNative() && this.#agentStart === this.#intent) this.#agentStream = true;
					this.#warm = true;
					this.#set("playing");
				}
			}
		} catch (err) {
			if (this.#intent !== intent) return;
			if (err instanceof DOMException && err.name === "NotAllowedError") {
				trace("music.player.denied.browser");
				const state = this.speech.state;
				const reason =
					state === "interrupted"
						? "Audio route interrupted."
						: state === "closed"
							? "Audio route closed."
							: state === "suspended"
								? "Audio route suspended."
								: "Browser blocked playback.";
				this.#blocked(
					this.#preparedRoute
						? `${this.#preparedRoute.reason} ${reason}`
						: this.#opted && !this.#output
							? `Voice output not prepared. ${reason}`
							: reason,
				);
			} else this.#fail();
		}
	}
	pause(talk = false, remote = false) {
		this.#remotePause = undefined;
		const ended = this.#cancelSwitch();
		if (!this.track) return;
		if (
			this.#hold &&
			this.#audio &&
			(this.#audio.ended || Math.abs(this.#audio.currentTime - this.#hold.position) > driftSeconds)
		)
			this.#heldSeek = this.#hold.position;
		if (this.#audio?.ended && this.#outputUnavailable() && !this.#hold && this.#lastProgress > 0)
			this.#heldSeek = this.#lastProgress;
		this.#cancelRecovery();
		this.#cancelNext();
		this.queue.invalidate();
		this.#manualStop = true;
		if (!this.#getNative()) this.#agentStream = false;
		++this.#intent;
		if (this.#pendingStart || ended) {
			this.#stop();
			this.#gate = "tap";
		} else if (this.#decoded) {
			clearInterval(this.#progress);
			this.#decoded.pause(remote);
			if (this.phase !== "paused" && this.phase !== "talking")
				this.#resumeAt = this.#sharedHold ?? this.#decoded.position();
			this.#sharedHold = undefined;
		} else if (this.#audio && !this.#fetching) {
			if (!this.#audio.paused) this.#audio.pause();
		} else this.#stop();
		this.#set(talk ? "talking" : "paused");
	}
}
