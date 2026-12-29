import type { ComponentType } from "react";

export interface Track {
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
	load(signal: AbortSignal): Promise<Blob>;
}

export interface Library {
	remembered?: boolean;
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
