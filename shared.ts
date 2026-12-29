export type OutputLoss = "timeout" | "interrupted" | "drift" | "closed" | "ended" | "blocked";
export interface CommandStart {
	readonly signal: AbortSignal;
	finish(): boolean;
}
export interface SharedTrack {
	readonly duration: number;
	position(): number;
	play(
		offset: number,
		end: () => void,
		interrupt: (reason?: OutputLoss) => void,
		hold?: (waiting: boolean) => void,
		token?: object,
	): boolean;
	pause(remote?: boolean): void;
	gain?(value: number): boolean;
	quiet(value: boolean): void;
	dispose(): void;
}
export interface PCMSource {
	readonly sampleRate: number;
	readonly channels: 1 | 2;
	readonly frames: number;
	read(firstFrame: number, frameCount: number, signal: AbortSignal): Promise<readonly Float32Array[]>;
}
export interface NativeRoute {
	readonly signal: AbortSignal;
	gain(value: number): boolean;
	dispose(): void;
}
export interface SharedOutput {
	native?(element: HTMLAudioElement): NativeRoute | undefined;
	requestSwitch?(active: SharedTrack, signal: AbortSignal, ended?: boolean | "resume"): CommandStart | undefined;
	stream?(
		source: PCMSource,
		signal: AbortSignal,
		token?: object,
		offset?: number,
		primerPaused?: boolean,
	): Promise<SharedTrack>;
	readonly epoch: number;
	readonly startupEpoch?: Promise<number>;
	readonly available: boolean;
	readonly sampleRate: number;
	revoke(): void;
	requestStart?(signal: AbortSignal, primerPaused?: boolean): CommandStart | undefined;
	usePrepared?(signal: AbortSignal, token: object): boolean;
	decode(data: ArrayBuffer, signal: AbortSignal, token?: object, primerPaused?: boolean): Promise<SharedTrack>;
}
export const encodedLimit = 32 * 1024 * 1024;
const pcmLimit = 64 * 1024 * 1024;
const overBudget = "Decoded track exceeds the 64 MiB Voice limit.";
export function wouldExceedPCM(header: ArrayBuffer, outputRate: number) {
	return preflight(header, outputRate) === overBudget;
}
function preflight(data: ArrayBuffer, outputRate: number): number | string | undefined {
	if (
		data.byteLength < 42 ||
		data.byteLength > encodedLimit ||
		!Number.isInteger(outputRate) ||
		outputRate < 8000 ||
		outputRate > 192000
	)
		return;
	const v = new DataView(data);
	let rate: number, channels: number, frames: number;
	if (v.getUint32(0) === 0x664c6143) {
		if ((v.getUint8(4) & 127) !== 0 || (v.getUint32(4) & 0xffffff) !== 34) return;
		const info = v.getUint32(18);
		rate = info >>> 12;
		channels = ((info >>> 9) & 7) + 1;
		frames = (info & 15) * 2 ** 32 + v.getUint32(22);
	} else {
		if (
			data.byteLength < 44 ||
			v.getUint32(0) !== 0x52494646 ||
			v.getUint32(4, true) + 8 !== data.byteLength ||
			v.getUint32(8) !== 0x57415645 ||
			v.getUint32(12) !== 0x666d7420 ||
			v.getUint32(16, true) !== 16 ||
			v.getUint16(20, true) !== 1 ||
			v.getUint32(36) !== 0x64617461 ||
			v.getUint32(40, true) + 44 !== data.byteLength
		)
			return;
		rate = v.getUint32(24, true);
		channels = v.getUint16(22, true);
		const block = v.getUint16(32, true);
		const bits = v.getUint16(34, true);
		if (![8, 16, 24, 32].includes(bits) || block !== (channels * bits) / 8 || v.getUint32(28, true) !== rate * block)
			return;
		frames = (data.byteLength - 44) / block;
	}
	if (!Number.isSafeInteger(frames) || frames <= 0 || rate < 8000 || rate > 192000 || channels < 1 || channels > 2)
		return;
	const seconds = frames / rate;
	if (Math.ceil(seconds * Math.max(rate, outputRate)) * channels * 4 > pcmLimit) return overBudget;
	return seconds;
}
export function durationForDecode(data: ArrayBuffer, outputRate: number) {
	const result = preflight(data, outputRate);
	return typeof result === "number" ? result : undefined;
}
type Fallback = { reason: string; browser: boolean };
export async function decodeShared(
	output: SharedOutput,
	blob: Blob,
	signal: AbortSignal,
	epoch: number,
	token?: object,
	primerPaused?: () => boolean,
): Promise<Fallback | SharedTrack> {
	if (blob.size > encodedLimit) return { browser: true, reason: "File exceeds the 32 MiB Voice limit." };
	signal.throwIfAborted();
	const bytes = await blob.arrayBuffer();
	signal.throwIfAborted();
	const seconds = preflight(bytes, output.sampleRate);
	if (epoch !== output.epoch) return { browser: false, reason: "Voice output changed during load." };
	if (typeof seconds !== "number")
		return { browser: true, reason: seconds ?? "Voice needs supported FLAC or PCM WAV." };
	let track: SharedTrack;
	try {
		track = await output.decode(bytes, signal, token, !token && primerPaused?.());
	} catch (error) {
		if (error instanceof DOMException && error.name === "QuotaExceededError")
			return { browser: false, reason: "Browser audio memory limit reached." };
		return error instanceof DOMException && error.name === "EncodingError"
			? { browser: true, reason: "Browser could not decode audio for Voice." }
			: { browser: false, reason: "Voice output busy, suspended or unavailable." };
	}
	if (
		signal.aborted ||
		!Number.isFinite(track.duration) ||
		track.duration <= 0 ||
		Math.abs(track.duration - seconds) > 0.05
	) {
		track.dispose();
		return { browser: false, reason: "Voice decoder duration mismatch." };
	}
	return track;
}
export interface AudioClient {
	prepare(): boolean | string;
	gesture?(): undefined | (() => void);
	ready(output: SharedOutput): void;
	closed(output: SharedOutput): void;
}
