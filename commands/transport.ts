export type Page = { lease: string; seq: number; local: "playing" | "paused" | "buffering" };
export type Clock = {
	epoch: number;
	barrier: string;
	pos: number;
	at: number;
	rate: number;
	playing: number;
	joined: number;
};
export type TransportView = Page &
	Clock & { guard: string; manage: boolean; revision: number; key: string; duration: number };
export type Report = {
	lease: string;
	seq: number;
	epoch: number;
	revision: number;
	op: "join" | "pause" | "ready" | "stall" | "ended";
	barrier?: string;
	guard?: string;
	duration?: number;
};
export type Speed = { readonly min: number; readonly max: number } | { readonly options: readonly number[] };
export interface QueueProvider {
	speed?: Speed;
	resume?: Pick<Clock, "pos" | "rate">;
	current(): { key: string; duration: number } | undefined;
	duration(ms: number): void;
	next(): boolean;
}
export interface SessionTransport {
	readonly epoch: number;
	readonly speed?: Speed;
	open(): Page;
	close(page: Page, now: number): void;
	view(page: Page): Clock & Page;
	snapshot(now: number): { pos: number; rate: number; playing: boolean } | undefined;
	delay(now: number): number | undefined;
	advance(now: number): boolean;
	change(now: number, stop?: boolean): boolean;
	shared(action: { op: string; pos?: number; rate?: number }, now: number): boolean;
	report(
		page: Page,
		action: { op: string; duration?: number; barrier?: string; guard?: string },
		now: number,
		rights: { guard: string; manage: boolean },
	): boolean;
	dispose(): void;
}
export interface Sessions {
	open(session: string, provider: QueueProvider): SessionTransport | undefined;
}
export interface SessionPort {
	readonly sourcesChanged?: EventTarget;
	sessions(key: object): Sessions | undefined;
}
