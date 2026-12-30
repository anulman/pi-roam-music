import type { ComponentType } from "react";

export interface RangeFile {
	size: number;
	read(offset: number, count: number, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>>;
}
interface Labels {
	id: string;
	title: string;
	detail?: string;
	artist?: string;
	album?: string;
	filename?: string;
	directory?: string;
	type?: string;
	disc?: number;
	track?: number;
}
export interface ServerTrack extends Labels {
	file?: never;
	load(signal: AbortSignal): Promise<Blob>;
}
export type Track = ServerTrack | (Labels & { file: RangeFile; load?: never });

export interface Library {
	remembered?: boolean;
	ranges?: boolean;
	name: string;
	tracks: readonly Track[];
	refresh?(): Promise<readonly Track[]>;
	dispose?(): void;
}

export interface SourceProps {
	connect(library: Library): void;
}

export interface Provider {
	id: string;
	name: string;
	Setup: ComponentType<SourceProps>;
}
