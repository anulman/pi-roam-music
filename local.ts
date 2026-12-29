import { fileLabels, textLabel, withFolders } from "./metadata.ts";
import type { Library, Track } from "./provider.ts";

export const limit = 64 * 1024 * 1024;
export const formats = /\.(?:mp3|wav|m4a|ogg|opus|flac|aac|aif|aiff)$/i;
export const selectedFiles = new WeakMap<Track, File>();

export function local(files: readonly File[]): Library {
	return {
		name: "Files",
		tracks: files
			.filter((f) => formats.test(f.name) && f.size && f.size <= limit)
			.map((file) => {
				const labels = fileLabels(file.name, file.webkitRelativePath);
				const track = {
					...labels,
					id: crypto.randomUUID(),
					title: textLabel(labels.filename?.replace(formats, "")) || labels.filename || "Untitled",
					detail: labels.directory,
					async load() {
						return file;
					},
				};
				selectedFiles.set(track, file);
				return withFolders(track, file.webkitRelativePath);
			}),
	};
}
