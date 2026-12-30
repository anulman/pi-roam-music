import type { ClientDevices } from "./device-contract.ts";
export type ReadPurpose = "current" | "prefetch" | "warm";
export interface MediaFile {
	available?(): boolean;
	blob?(signal: AbortSignal): Blob | Promise<Blob>;
	size: number;
	mime: string;
	length?(signal: AbortSignal): Promise<number>;
	read(offset: number, length: number, signal: AbortSignal, purpose?: ReadPurpose): Promise<Uint8Array<ArrayBuffer>>;
}
export interface Item extends MediaFile {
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
	phase: "idle" | "loading" | "playing" | "paused" | "suspended" | "ended" | "error";
	position: number;
	duration: number;
	seekable: boolean;
	reason?: string;
	prepared: boolean;
	gain?: number;
}
export type DriverCommand =
	| { type: "play"; selection?: Selection; offset?: number }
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
	| "seeking"
	| "seeked"
	| "error"
	| "sourcechange"
	| "ready";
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
	snapshot(): Snapshot;
	dispatch(command: DriverCommand): boolean;
}
export interface DriverPort {
	driver(key: object, permission: AbortSignal): Driver | undefined;
}
