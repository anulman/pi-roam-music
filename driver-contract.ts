import type { Clock, Report, TransportView } from "./commands/transport.ts";
import type { ClientDevices } from "./device-contract.ts";
export type ReadPurpose = "current" | "prefetch" | "warm";
export interface MediaFile {
	available?(): boolean;
	/** Immutable, privately readable revision. Abort on any loss of read authority. */
	windowLease?(): { signal: AbortSignal; active(): boolean };
	blob?(signal: AbortSignal): Blob | Promise<Blob>;
	size: number;
	mime: string;
	length?(signal: AbortSignal): Promise<number>;
	read(offset: number, length: number, signal: AbortSignal, purpose?: ReadPurpose): Promise<Uint8Array<ArrayBuffer>>;
}
export interface Item extends MediaFile {
	rangeOnly?: boolean;
	resolve?(
		signal: AbortSignal,
		route: "range" | "blob" | undefined,
		accepts: (header: Uint8Array) => boolean,
	): Promise<number | Blob>;
	id: string;
	title: string;
	artist?: string;
	album?: string;
	filename?: string;
}
export interface Selection {
	current: Item;
	next?: Item;
	previous?: Item;
}
export interface Snapshot {
	id?: string;
	rate?: number;
	phase: "idle" | "buffering" | "loading" | "playing" | "paused" | "suspended" | "ended" | "error";
	position: number;
	duration: number;
	seekable: boolean;
	reason?: string;
	prepared: boolean;
	route?: "range" | "blob";
	gain?: number;
}
export type DriverCommand =
	| { type: "switch"; from: string; selection: Selection; explicitRequest: true }
	| { type: "rate"; rate: number }
	| { type: "play"; selection?: Selection; offset?: number; explicitRequest?: true }
	| { type: "pause" | "stop" | "next" | "previous" }
	| { type: "seek"; position: number }
	| { type: "queue"; selection: Selection }
	| {
			type: "configure";
			ranges?: boolean;
			lock: boolean;
			shared: boolean;
			idleVoice?: boolean;
			duck: boolean;
			quiet: boolean;
	  };
export type DriverEvent = CustomEvent<Snapshot>;
export type DriverEventName =
	| "change"
	| "play"
	| "pause"
	| "suspend"
	| "ended"
	| "stop"
	| "native-stop"
	| "seeking"
	| "seeked"
	| "error"
	| "sourcechange"
	| "ready";
export interface SourceBinding {
	start(seconds: number): boolean;
	leave(reason?: string): void;
}
export interface Listener {
	readonly tab: string;
	readonly active: boolean;
	readonly resumable: boolean;
	interrupt(): void;
	release(): void;
	advance(view: TransportView, now: number, source: SourceBinding): Report | undefined;
	rejected(report: Report): boolean;
}

export interface Driver extends EventTarget {
	readonly continuity?: { readonly state: "live" | "held" | "closed"; subscribe(fn: () => void): () => void };
	readonly devices?: ClientDevices;
	addEventListener(
		type: DriverEventName,
		listener: (event: DriverEvent) => void,
		options?: boolean | AddEventListenerOptions,
	): void;
	addEventListener(
		type: string,
		listener: EventListenerOrEventListenerObject | null,
		options?: boolean | AddEventListenerOptions,
	): void;
	readonly signal: AbortSignal;
	supports?(mime: string, source: "blob" | "range"): boolean;
	listen?(view: TransportView, prior?: Listener): Listener | undefined;
	acceptsCompressed?(file: MediaFile, signal: AbortSignal): Promise<boolean>;
	acceptsWave?(header: Uint8Array, size: number): boolean;
	acceptsFlac?(header: Uint8Array): boolean;
	voiceOutput?(): "solo" | "shared" | "pending" | "held" | "idle";
	preparedRoute?(): Snapshot["route"];
	position?(view: Clock, duration: number, now: number): number;
	snapshot(): Snapshot;
	continueAfterGap?(id: string): void;
	dispatch(command: DriverCommand): boolean;
}
export interface DriverPort {
	driver(key: object, permission: AbortSignal): Driver | undefined;
}
