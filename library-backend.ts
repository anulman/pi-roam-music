import type { Context } from "@earendil-works/pi-roam/v1";
export type SourceKind = "local" | "dropbox";
export type LibraryCore = {
	create(owner: string, kind: SourceKind, name: string, setup: (id: string) => Promise<string>): Promise<string>;
	owns(owner: string, id: string, kind: SourceKind): boolean;
	binding(id: string): string | undefined;
	guard(id: string): string;
	changed(id: string): void;
};
export type Recording = { key: string; title: string; artist?: string; album?: string; type: string; size: number };
export type LibraryBackend = {
	online(id: string): boolean;
	tracks(id: string, signal: AbortSignal, ctx: Context): Promise<Recording[]>;
	read(id: string, key: string, start: number, count: number, signal: AbortSignal, ctx: Context): Promise<Uint8Array>;
	remove(id: string, ctx: Context): Promise<void>;
};
