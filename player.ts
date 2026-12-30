import type { Command, Reply } from "./commands/contract.ts";
import { diag } from "./diagnostics.ts";
import { discover, filterTracks } from "./discovery.ts";
import type { Driver } from "./driver-contract.ts";
import { SpeechPolicy } from "./duck.ts";
import { localControl } from "./local-play.ts";
import type { Library, Track } from "./provider.ts";
import { Expired } from "./providers/cloud/dropbox.ts";
import { Queue } from "./queue.ts";
import { QueueJournal, type QueueStore, restoreQueue } from "./queue-memory.ts";
import { WindowedQueue } from "./selection.ts";

type Phase = "idle" | "loading" | "playing" | "paused" | "talking" | "error";
type Result = Reply | { accepted: true };

export class Player {
	library?: Library;
	queue = new Queue();
	queueMessage = "";
	sharedUnsaved = false;
	duckUnsaved = false;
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
	#permission = () => (this.available ? this.#reads.signal : AbortSignal.abort());
	transport(connected: boolean) {
		if (this.#offline === !connected) return;
		this.#offline = !connected;
		if (!connected) {
			this.#epoch++;
			this.#token++;
			this.#reads.abort();
			this.#reads = new AbortController();
			this.#pending = this.#agent;
			if (this.library?.remembered && this.#window) {
				if (this.#guard) this.#checking ??= this.#guard;
				else this.#reset();
			}
		}
		this.#notify();
	}
	guard(value: string) {
		this.#guard = value;
	}
	get checking() {
		return this.#checking;
	}
	checked(epoch: number, ok: boolean) {
		if (epoch !== this.#epoch || !this.#checking) return;
		this.#checking = undefined;
		if (!ok) this.#reset();
		this.#notify();
	}
	confirmAccess(epoch: number, scope: object) {
		if (epoch !== this.#epoch) return;
		if (this.#pending && this.#scope !== scope) this.revokeAccess();
		this.#scope = scope;
		if (this.#pending) {
			this.#pending = false;
			this.#notify();
		}
	}
	#restore?: { person: string; signal: AbortSignal };
	#binding?: { person: string; driver: Driver };
	#opted = false;
	#lock = false;
	#window?: WindowedQueue;
	#token = 0;
	#absent = false;
	#local?: ReturnType<typeof localControl>;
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
	get #driver() {
		return this.#owner && this.#binding?.person === this.#owner ? this.#binding.driver : undefined;
	}
	devices = () => this.#driver?.devices;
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
		this.standalone(false);
		this.#binding = { person, driver };
		const end = () => {
			if (this.#binding?.driver !== driver) return;
			this.#binding = undefined;
			this.#opted = false;
			this.#reset(false);
			grant.abort();
			this.#notify();
		};
		const unsubscribe = driver.continuity?.subscribe(() => {
			if (driver.continuity?.state === "held") this.transport(false);
			if (driver.continuity?.state === "closed") end();
			if (driver.continuity?.state === "live") this.#configure();
			this.#notify();
		});
		if (unsubscribe) grant.signal.addEventListener("abort", unsubscribe, { once: true });
		driver.signal.addEventListener("abort", end, { once: true, signal: grant.signal });
		driver.addEventListener("change", this.#change, { signal: grant.signal });
		driver.addEventListener(
			"pause",
			() => {
				if (this.#active) {
					this.queue.invalidate();
					this.#notify();
				}
			},
			{ signal: grant.signal },
		);
		this.#configure();
		this.#notify();
		return end;
	}
	standalone(absent: boolean) {
		this.#absent = absent;
		if (!absent && this.#local) {
			this.#reset();
			this.#notify();
		}
	}
	#change = () => {
		const snapshot = this.#driver?.snapshot();
		const window = this.#window;
		if (window && snapshot) {
			if (!snapshot.id) this.#reset(false);
			else {
				const moved = snapshot.id !== window.id;
				if (moved) {
					if (!window.move(this.queue, snapshot.id)) {
						this.#reset();
						this.#notify();
						return;
					}
					this.#token++;
					this.#driver?.dispatch({ type: "queue", selection: window.selection() });
				}
				if (snapshot.phase === "playing") this.#talk = false;
				const prior = this.#seconds;
				this.#seconds = snapshot.phase === "ended" ? 0 : snapshot.position;
				if (moved || snapshot.phase !== "playing" || Math.floor(prior / 5) !== Math.floor(this.#seconds / 5))
					this.checkpoint();
			}
		}
		this.#notify();
	};
	#configure() {
		const pair = this.#binding;
		if (!pair) return;
		const allowed = pair.person === this.#owner;
		const restoring = this.#restore?.person === pair.person && !this.#restore.signal.aborted;
		pair.driver.dispatch({
			type: "configure",
			shared: this.#opted && (allowed || restoring),
			...(this.#opted && !this.library && !restoring && !allowed ? { idleVoice: true } : {}),
			ranges: restoring || (allowed && this.library?.ranges === true),
			duck: allowed && this.speech.enabled,
			quiet: this.speech.quiet,
			lock: allowed && this.#lock,
		});
	}
	get sharedReady() {
		return this.#driver?.snapshot().prepared === true;
	}
	get playbackGain() {
		return this.phase === "playing" ? this.#active?.gain : undefined;
	}
	get sharedPlaying() {
		return this.sharedReady && this.phase === "playing";
	}
	get waitingForOutput() {
		return this.#active?.phase === "suspended";
	}
	configureLock(person: string, enabled: boolean) {
		if (this.#owner && this.#owner !== person) return;
		this.#lock = enabled;
		this.#configure();
	}
	configureShared(person: string, enabled: boolean) {
		if (this.#binding?.person !== person) return;
		this.#opted = enabled;
		this.#configure();
	}
	configureDucking(person: string, enabled: boolean) {
		if (this.belongsTo(person) && this.speech.enabled !== enabled) this.speech.configure(enabled);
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
		const a = this.#local?.audio;
		const phase = a ? (a.error ? "error" : a.paused ? "paused" : "playing") : this.#active?.phase;
		if (phase === "loading" || phase === "playing" || phase === "error") return phase;
		return this.#talk ? "talking" : "paused";
	}
	get loading() {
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
	get error() {
		if (this.#message) return this.#message;
		if (this.waitingForOutput) return "Playback suspended by the system.";
		if (this.phase === "error") {
			switch (this.#active?.reason) {
				case "unsupported":
					return "This track cannot be streamed in this browser.";
				case "stream":
					return "Could not load or buffer this stream.";
				case "media":
					return "The browser could not play this media.";
				case "denied":
					return "The browser did not start playback.";
				default:
					return "Could not play this track.";
			}
		}
		return "";
	}
	get position() {
		return this.#local?.audio.currentTime ?? this.#active?.position ?? this.#seconds;
	}
	get duration() {
		const duration = this.#local?.audio.duration ?? this.#active?.duration;
		return duration && Number.isFinite(duration) ? duration : 0;
	}
	get seekable() {
		return this.#local ? this.duration > 0 : !!this.#active?.seekable;
	}
	get seekToken() {
		return this.#token;
	}
	seek(seconds: number, token: number) {
		if (!this.available || token !== this.#token || !this.seekable || !Number.isFinite(seconds)) return false;
		if (this.#local) {
			this.#local.audio.currentTime = Math.max(0, Math.min(seconds, this.duration));
			return true;
		}
		return this.#driver?.dispatch({ type: "seek", position: seconds }) ?? false;
	}
	checkpoint = () => this.#journal?.checkpoint(this.queue, this.#seconds);
	lifecycle = () => this.checkpoint();
	#reset(stop = true) {
		this.#token++;
		const window = this.#window;
		this.#window = undefined;
		this.#local?.close();
		this.#local = undefined;
		this.#message = "";
		this.#agent = false;
		this.#pending = false;
		this.#checking = undefined;
		this.#talk = false;
		window?.close();
		if (stop && window) this.#driver?.dispatch({ type: "stop" });
	}
	#updated() {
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
		if (generation !== this.#generation || this.library || (!source.tracks.length && !source.refresh)) {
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
				const journal: QueueJournal = new QueueJournal(store, this.queue, this.#seconds, (message) => {
					if (this.#journal !== journal) return;
					this.queueMessage = message;
					this.#notify();
				});
				this.#journal = journal;
				this.queueMessage = saved
					? `Queue restored${this.#seconds ? ` · ${this.#seconds}s` : ""}.`
					: "Queue saves in this browser.";
				if (saved?.missing) journal.checkpoint(this.queue, this.#seconds, true);
			} catch {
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
		if (!this.available || !source?.refresh || this.refreshing) return;
		this.refreshing = true;
		this.refreshMessage = "";
		this.#notify();
		try {
			const tracks = await source.refresh();
			if (this.library !== source) return;
			const previous = this.track;
			const empty = !source.tracks.length;
			source.tracks = tracks;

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
		this.queueMessage = "";
		this.#seconds = 0;
		this.#generation++;
		this.#reset();
		this.#restore = undefined;
		this.#opted = false;
		this.sharedUnsaved = false;
		this.duckUnsaved = false;
		const previous = this.library;
		this.library = undefined;
		this.#owner = undefined;
		this.refreshing = false;
		this.refreshMessage = "";
		this.queue = new Queue();
		this.speech.configure(false);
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
	control = (command: Command): Result => {
		diag(`music.access.take.${command.cmd}`);
		const result = this.#execute(command, true);
		diag("error" in result ? "music.access.reply.rejected" : "music.access.reply.accepted");
		return result;
	};
	revokeAccess = () => {
		diag("music.access.revoke");
		this.#scope = undefined;
		if (this.#agent) {
			this.checkpoint();
			this.#reset();
			this.#notify();
		}
	};
	execute(command: Command): Result {
		return this.#execute(command, false);
	}
	#execute(command: Command, authorized: boolean): Result {
		const tracks = this.library?.tracks;
		const unavailable = { error: "unavailable" } as const;
		if (!tracks?.length || (!this.available && (authorized || command.cmd !== "pause"))) return unavailable;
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
				return this.select(index, authorized) ? this.queueState() : unavailable;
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
			case "resume":
				if (!this.track || (this.phase !== "talking" && this.phase !== "paused") || !this.#start(authorized))
					return unavailable;
				break;
			case "play": {
				const { query } = command;
				if (query !== undefined) {
					const text = query.trim().toLowerCase();
					if (!text || text.length > 100) return { error: "invalid" };
					const exact = tracks.filter((t) => t.title.toLowerCase() === text);
					const matches = exact.length
						? exact
						: filterTracks(tracks, { text }).filter((t) =>
								[t.title, t.filename].some((label) => label?.toLowerCase().includes(text)),
							);
					if (matches.length !== 1) return { error: matches.length ? "ambiguous" : "no_match" };
					if (!this.playOnly(matches[0], authorized)) return unavailable;
				} else if (!this.#start(authorized)) return unavailable;
				break;
			}
			case "next":
			case "previous": {
				if (!this.track) return unavailable;
				const index = this.queue.current + (cmd === "next" ? 1 : -1);
				if (!this.queue.entries[index]) return unavailable;
				if (this.#window) {
					if (!this.#driver?.dispatch({ type: cmd })) return unavailable;
					this.#agent ||= authorized;
				} else if (this.phase === "playing") {
					if (!this.select(index, authorized)) return unavailable;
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
	playOnly(track: Track, authorized = false) {
		return !("error" in this.execute({ cmd: "replace", ids: [track.id] })) && this.select(0, authorized);
	}
	play = () => {
		this.#start(false);
	};
	select(index: number, authorized = false) {
		if (!this.available || !this.queue.entries[index]) return false;
		this.#reset();
		this.queue.cue(index);
		this.#seconds = 0;
		return this.#start(authorized);
	}
	#start(authorized: boolean) {
		if (!this.available) return false;
		if (!this.track && !this.queue.cue(0)) return false;
		const track = this.track;
		if (!track) return false;
		if (this.phase === "playing" || this.phase === "loading") return true;
		this.#message = "";
		this.#talk = false;
		const driver = this.#driver;
		if (driver) {
			if (this.#active?.phase === "error") this.#reset();
			this.#agent = authorized;
			this.#window ??= new WindowedQueue(this.queue, this.#permission);
			const accepted = driver.dispatch({ type: "play", selection: this.#window.selection(), offset: this.#seconds });
			if (!accepted && !this.#active) {
				this.#reset(false);
				this.#message = "Audio output is not ready.";
			}
			this.checkpoint();
			this.#notify();
			return accepted;
		}
		if (
			!authorized &&
			this.#absent &&
			document.visibilityState === "visible" &&
			navigator.userActivation?.isActive === true
		) {
			this.#local ??= localControl(track, () => this.#notify());
			const local = this.#local;
			if (local) {
				void local.audio.play().catch(() => {
					if (this.#local === local) {
						this.#message = "Could not play this file.";
						this.#notify();
					}
				});
				this.#notify();
				return true;
			}
		}
		this.#message = "Pi Roam Audio is unavailable.";
		this.#notify();
		return false;
	}
	pause(talk = false) {
		if (!this.track) return;
		this.#talk = talk;
		this.#local?.audio.pause();
		this.#driver?.dispatch({ type: "pause" });
		this.queue.invalidate();
		this.checkpoint();
		this.#notify();
	}
}
