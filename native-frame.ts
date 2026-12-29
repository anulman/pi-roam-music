import { captureDiagnostics, diag } from "./diagnostics.ts";
import { music } from "./plugin.ts";
import type { FlacFile } from "./provider.ts";

const path = music.route("stream/frame");
const page = 256 * 1024;
const burst = page * 8;
// A FLAC seek can probe the tail and several frame boundaries before time advances.
const seekBurst = page * 32;
const stallMs = 12000;

export class RangeBudget {
	#credit = burst;
	#last = 0;
	#wake?: () => void;
	#serial = Promise.resolve();
	#file: FlacFile;
	constructor(file: FlacFile) {
		this.#file = file;
	}
	advance(position: number, duration: number, seek = false) {
		if (!Number.isFinite(position) || position < 0 || !Number.isFinite(duration) || duration <= 0) return;
		const rate = Math.max(256 * 1024, (2 * this.#file.size) / duration);
		this.#credit = seek
			? seekBurst
			: Math.min(Math.max(burst, this.#credit), this.#credit + Math.max(0, position - this.#last) * rate);
		this.#last = position;
		this.#wake?.();
	}
	read(at: number, n: number, signal: AbortSignal) {
		const read = this.#serial.then(async () => {
			signal.throwIfAborted();
			if (
				!Number.isSafeInteger(at) ||
				!Number.isSafeInteger(n) ||
				at < 0 ||
				n <= 0 ||
				n > page ||
				at + n > this.#file.size
			)
				throw Error("Invalid media range");
			while (this.#credit < n) {
				await new Promise<void>((ok) => {
					const wake = () => {
						signal.removeEventListener("abort", wake);
						this.#wake = undefined;
						ok();
					};
					this.#wake = wake;
					signal.addEventListener("abort", wake, { once: true });
				});
				signal.throwIfAborted();
			}
			this.#credit -= n;
			const bytes = await this.#file.read(at, n, signal);
			signal.throwIfAborted();
			if (bytes.byteLength !== n) throw Error("Short media range");
			return bytes;
		});
		this.#serial = read.then(
			() => {},
			() => {},
		);
		return read;
	}
}

export class NativeFrame {
	#frame: HTMLIFrameElement;
	#worker?: ServiceWorkerContainer;
	#release?: () => void;
	#script?: string;
	#closed = false;
	static create() {
		if (
			typeof document === "undefined" ||
			!document.body ||
			!globalThis.navigator?.serviceWorker ||
			!navigator.locks ||
			!window.isSecureContext
		)
			return;
		try {
			return new NativeFrame();
		} catch {
			return;
		}
	}
	readonly #trace = captureDiagnostics();
	private constructor() {
		const frame = document.createElement("iframe");
		this.#frame = frame;
		frame.hidden = true;
		frame.title = "Music";
		frame.src = path;
		frame.addEventListener(
			"load",
			() =>
				void this.#setup().catch(() => {
					this.#trace("music.stream.fail");
					this.dispose();
				}),
			{ once: true },
		);
		document.body.append(frame);
		diag("music.stream.mount");
	}
	async #setup() {
		const view = this.#frame.contentWindow;
		if (!view || view.location.pathname !== path || this.#closed) return;
		const sw = view.navigator.serviceWorker;
		const script = new URL("bridge.js", view.location.href).href;
		const key = `music:${script}`;
		await navigator.locks.request(key, { mode: "shared" }, async () => {
			if (this.#closed) return;
			const owner = navigator.serviceWorker;
			await owner.register(script);
			this.#trace("music.stream.registered");
			if (!this.#closed) {
				this.#script = script;
				this.#worker = sw;
				await new Promise<void>((release) => {
					this.#release = release;
				});
			}
		});
		await navigator.locks.request(key, { ifAvailable: true }, async (lock) => {
			if (!lock) return;
			const reg = await navigator.serviceWorker.getRegistration(path);
			if (reg?.scope !== new URL("./", script).href) return;
			const active = reg.installing ?? reg.waiting ?? reg.active;
			if (active?.scriptURL === script) await reg.unregister();
		});
	}
	createAudio() {
		const view = this.#frame.contentWindow;
		if (this.#closed || !view || view.location.pathname !== path) return;
		return view.document.createElement("audio");
	}
	open(file: FlacFile, signal: AbortSignal, audio: HTMLAudioElement, failed: () => void) {
		const worker = this.#worker,
			view = this.#frame.contentWindow;
		if (
			this.#closed ||
			signal.aborted ||
			!worker?.controller ||
			!view ||
			view.document !== audio.ownerDocument ||
			worker.controller.scriptURL !== this.#script
		) {
			diag("music.stream.deny");
			throw Error("Music frame unavailable");
		}
		diag("music.stream.control");
		const key = `item/${crypto.randomUUID()}`;
		diag("music.stream.open");
		const trace = captureDiagnostics();
		let firstRead = true;
		const budget = new RangeBudget(file);
		const progress = () => budget.advance(audio.currentTime, audio.duration);
		let deadline: ReturnType<typeof setTimeout> | undefined;
		const settled = () => {
			clearTimeout(deadline);
		};
		const seek = () => {
			diag("music.stream.seek");
			settled();
			budget.advance(audio.currentTime, audio.duration, true);
			deadline = setTimeout(() => {
				if (!signal.aborted && audio.seeking) failed();
			}, stallMs);
		};
		const ports = new Set<() => void>();
		function serve(event: MessageEvent) {
			const port = event.ports[0];
			if (!port || event.source !== worker?.controller) return;
			if (event.data !== key || signal.aborted) {
				port.postMessage(null);
				port.close();
				return;
			}
			if (ports.size >= 4) ports.values().next().value?.();
			const stop = new AbortController();
			const close = () => {
				stop.abort();
				ports.delete(close);
				port.postMessage(null);
				port.close();
			};
			ports.add(close);
			let pending = false;
			port.onmessage = async ({ data }) => {
				if (pending || !Array.isArray(data) || data.length !== 2) return close();
				pending = true;
				try {
					const bytes = await budget.read(data[0], data[1], stop.signal);
					if (!stop.signal.aborted) {
						port.postMessage(bytes, [bytes.buffer]);
						if (firstRead) {
							firstRead = false;
							trace("music.stream.serve");
						}
					}
				} catch {
					close();
				} finally {
					pending = false;
				}
			};
			port.postMessage(file.size);
		}
		worker.addEventListener("message", serve);
		audio.addEventListener("timeupdate", progress);
		audio.addEventListener("seeking", seek);
		audio.addEventListener("seeked", settled);
		signal.addEventListener(
			"abort",
			() => {
				worker.removeEventListener("message", serve);
				audio.removeEventListener("timeupdate", progress);
				audio.removeEventListener("seeking", seek);
				audio.removeEventListener("seeked", settled);
				settled();
				for (const close of ports) close();
			},
			{ once: true },
		);
		return new URL(key, view.location.href).href;
	}
	dispose() {
		if (this.#closed) return;
		this.#closed = true;
		diag("music.stream.release");
		this.#frame.remove();
		this.#release?.();
	}
}
