import type { ComponentType } from "react";
import type { Driver, Item, ReadPurpose } from "./driver-contract.ts";

export interface RangeFile {
	privateRevision?(): AbortSignal;
	mime?: string;
	size: number;
	read(
		offset: number,
		count: number,
		signal: AbortSignal,
		purpose?: ReadPurpose,
		active?: () => boolean,
	): Promise<Uint8Array<ArrayBuffer>>;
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
	codec?: string;
	disc?: number;
	track?: number;
}
export interface ServerTrack extends Labels {
	bytes?: number;
	stream?(): RangeFile & Required<Pick<Item, "resolve">>;
	file?: never;
	load(signal: AbortSignal): Promise<Blob>;
}
export type Track = ServerTrack | (Labels & { file: RangeFile; load?: never });

export interface Library {
	named?: string;
	guard?: string;
	remembered?: boolean;
	ranges?: boolean;
	name: string;
	tracks: readonly Track[];
	refresh?(): Promise<readonly Track[]>;
	dispose?(): void;
}

export interface SourceProps {
	supports?: Driver["supports"];
	connect(library: Library): void;
}

export interface Provider {
	id: string;
	name: string;
	Setup: ComponentType<SourceProps>;
}
