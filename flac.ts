import { FlacError, type Format, frame, Incomplete, valid } from "./flac-frame.ts";
import { limit } from "./local.ts";
import type { FlacFile } from "./provider.ts";
import type { PCMSource } from "./shared.ts";

const page = 256 * 1024;
const maxMetadata = 8 * 1024 * 1024;
type Point = { first: number; offset: number };
class Pages {
	file: FlacFile;
	cache = new Map<number, Uint8Array>();
	constructor(file: FlacFile) {
		this.file = file;
	}
	async bytes(offset: number, signal: AbortSignal) {
		signal.throwIfAborted();
		valid(offset >= 0 && offset < this.file.size);
		let hit = this.cache.get(offset);
		if (!hit) {
			const length = Math.min(page, this.file.size - offset);
			hit = await this.file.read(offset, length, signal);
			signal.throwIfAborted();
			valid(hit.byteLength === length);
			if (this.cache.size >= 2) this.cache.delete(this.cache.keys().next().value!);
			this.cache.set(offset, hit);
		}
		return hit;
	}
	async view(offset: number, minimum: number, signal: AbortSignal) {
		const start = offset - (offset % page);
		const data = (await this.bytes(start, signal)).subarray(offset - start);
		if (data.length >= minimum || start + page >= this.file.size) return data;
		const extra = await this.bytes(start + page, signal);
		const buffer = new Uint8Array(data.length + extra.length);
		buffer.set(data);
		buffer.set(extra, data.length);
		return buffer;
	}
}
async function header(pages: Pages, signal: AbortSignal) {
	const bytes = await pages.bytes(0, signal),
		data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	valid(data.getUint32(0) === 0x664c6143 && (data.getUint32(4) & 0x7fffffff) === 34);
	const info = data.getUint32(18),
		sampleRate = info >>> 12,
		channels = ((info >>> 9) & 7) + 1,
		depth = ((info >>> 4) & 31) + 1;
	const frames = (info & 15) * 2 ** 32 + data.getUint32(22),
		block = data.getUint16(10);
	valid(
		sampleRate >= 8000 &&
			sampleRate <= 192000 &&
			frames > 0 &&
			frames <= sampleRate * 86400 &&
			(channels === 1 || channels === 2) &&
			depth >= 8 &&
			depth <= 24 &&
			data.getUint16(8) >= 16 &&
			data.getUint16(8) <= block &&
			block <= 16384,
	);
	const format: Format = { sampleRate, channels, frames, block, depth };
	let offset = 42,
		last = bytes[4] & 128;
	for (let i = 0; !last; i++) {
		valid(i < 128);
		const m = await pages.view(offset, 4, signal);
		valid(m.length >= 4 && (m[0] & 127) > 0 && (m[0] & 127) < 127);
		last = m[0] & 128;
		offset += 4 + (m[1] << 16) + (m[2] << 8) + m[3];
		valid(offset <= maxMetadata);
	}
	valid(offset < pages.file.size);
	return { offset, format };
}
async function decode(pages: Pages, format: Format, point: Point, signal: AbortSignal) {
	const bytes = await pages.view(point.offset, 1, signal);
	try {
		return frame(bytes, format, point.first);
	} catch (error) {
		if (!(error instanceof Incomplete) || bytes.length >= page || bytes.length + point.offset === pages.file.size)
			throw new FlacError("Invalid FLAC frame.");
		try {
			return frame(await pages.view(point.offset, page, signal), format, point.first);
		} catch {
			signal.throwIfAborted();
			throw new FlacError("Incomplete FLAC frame.");
		}
	}
}
async function seek(pages: Pages, format: Format, target: number, low: Point, signal: AbortSignal) {
	let high = { first: format.frames, offset: pages.file.size };
	for (let i = 0; i < 10 && high.offset - low.offset > 256 && target - low.first > format.sampleRate; i++) {
		const guess =
			low.offset + Math.floor(((target - low.first) / (high.first - low.first)) * (high.offset - low.offset));
		const offset = Math.max(low.offset + 1, guess - Math.min(16384, Math.floor((high.offset - low.offset) / 8)));
		const bytes = await pages.view(offset, page, signal);
		let found = false,
			attempts = 0;
		for (let j = 0; j < bytes.length - 6; j++) {
			if (bytes[j] !== 255 || (bytes[j + 1] & 254) !== 248) continue;
			if (++attempts > 256) return low;
			try {
				const { start } = frame(bytes.subarray(j), format);
				if (start <= low.first || start >= high.first) continue;
				const point = { first: start, offset: offset + j };
				if (start <= target) low = point;
				else high = point;
				found = true;
				break;
			} catch {}
		}
		if (!found) break;
	}
	return low;
}
export async function openFlac(file: FlacFile, signal: AbortSignal): Promise<PCMSource> {
	valid(Number.isSafeInteger(file.size) && file.size >= 42 && file.size <= limit);
	const pages = new Pages(file);
	const { offset, format } = await header(pages, signal);
	const { channels, sampleRate, frames } = format,
		scale = 2 ** (1 - format.depth);
	let next = { offset, first: 0 },
		current: ReturnType<typeof frame> | undefined;
	return {
		channels,
		sampleRate,
		frames,
		async read(first, count, stop) {
			signal.throwIfAborted();
			stop.throwIfAborted();
			valid(
				Number.isSafeInteger(first) &&
					first >= 0 &&
					Number.isSafeInteger(count) &&
					count > 0 &&
					count <= sampleRate &&
					first + count <= frames,
			);
			const active = AbortSignal.any([signal, stop]);
			const pcm = Array.from({ length: channels }, () => new Float32Array(count));
			let block = current,
				point = next;
			if (!block || first < block.start || first >= point.first) {
				block = undefined;
				point = await seek(pages, format, first, first < point.first ? { offset, first: 0 } : point, active);
			}
			let work = 0;
			for (let written = 0; written < count; ) {
				active.throwIfAborted();
				if (!block) {
					if (work >= sampleRate) {
						await new Promise<void>((resolve) => {
							const channel = new MessageChannel();
							channel.port1.onmessage = () => {
								channel.port1.close();
								channel.port2.close();
								resolve();
							};
							channel.port2.postMessage(0);
						});
						active.throwIfAborted();
						work = 0;
					}
					block = await decode(pages, format, point, active);
					work += block.count;
					point = { offset: point.offset + block.bytes, first: point.first + block.count };
					valid((point.first === frames) === (point.offset === file.size));
				}
				const skip = first + written - block.start;
				valid(skip >= 0);
				const n = Math.min(count - written, block.count - skip);
				if (n > 0) {
					for (let c = 0; c < channels; c++)
						for (let j = 0; j < n; j++) pcm[c][written + j] = block.pcm[c][skip + j] * scale;
					written += n;
				}
				if (skip + n >= block.count) block = undefined;
			}
			active.throwIfAborted();
			current = block;
			next = point;
			return pcm;
		},
	};
}
