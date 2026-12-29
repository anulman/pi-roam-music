export class FlacError extends Error {}
export function valid(ok: unknown): asserts ok {
	if (!ok) throw new FlacError("Invalid or unsupported FLAC.");
}
export interface Format {
	sampleRate: number;
	channels: 1 | 2;
	frames: number;
	depth: number;
	block: number;
}
export class Incomplete extends Error {}
class Bits {
	at = 0;
	readonly data: Uint8Array;
	constructor(data: Uint8Array) {
		this.data = data;
	}
	take(n: number) {
		if (this.at + n > this.data.length * 8) throw new Incomplete();
		let result = 0;
		while (n) {
			const bits = 8 - (this.at & 7),
				used = Math.min(n, bits);
			result = result * (1 << used) + ((this.data[this.at >>> 3] >>> (bits - used)) & ((1 << used) - 1));
			this.at += used;
			n -= used;
		}
		return result;
	}
	signed(n: number) {
		const u = this.take(n);
		return u >= 2 ** (n - 1) ? u - 2 ** n : u;
	}
	unary() {
		const start = this.at;
		while (this.at % 8 === 0 && this.data[this.at >>> 3] === 0) this.at += 8;
		while (!this.take(1)) {}
		return this.at - start - 1;
	}
	number() {
		const b = this.take(8);
		if (b < 128) return b;
		const count = Math.clz32((~b & 255) << 24);
		valid(count >= 2 && count <= 7);
		let value = b & (127 >>> count);
		for (let i = 1; i < count; i++) {
			const byte = this.take(8);
			valid(byte >>> 6 === 2);
			value = value * 64 + (byte & 63);
		}
		valid(value >= [0, 0, 128, 2048, 65536, 2097152, 67108864, 2147483648][count]);
		return value;
	}
}
const crc16 = Uint16Array.from({ length: 256 }, (_, byte) => {
	let v = byte << 8;
	for (let i = 0; i < 8; i++) v = (v << 1) ^ (v & 0x8000 ? 0x8005 : 0);
	return v;
});
function headerCRC(bytes: Uint8Array) {
	let v = 0;
	for (const byte of bytes) {
		v ^= byte;
		for (let j = 0; j < 8; j++) v = ((v << 1) ^ (v & 128 ? 7 : 0)) & 255;
	}
	return v;
}
const fixed = [[], [1], [2, -1], [3, -3, 1], [4, -6, 4, -1]];
function subframe(bits: Bits, count: number, width: number) {
	valid(!bits.take(1));
	const kind = bits.take(6),
		wasted = bits.take(1) ? bits.unary() + 1 : 0;
	width -= wasted;
	valid(width > 0);
	const pcm = new Int32Array(count);
	if (kind === 0) pcm.fill(bits.signed(width));
	else if (kind === 1) {
		for (let i = 0; i < count; i++) pcm[i] = bits.signed(width);
	} else {
		const order = kind >= 32 ? kind - 31 : kind - 8;
		valid(order >= 0 && order <= count && (kind >= 32 || order <= 4));
		for (let i = 0; i < order; i++) pcm[i] = bits.signed(width);
		let coef = fixed[order],
			scale = 1;
		if (kind >= 32) {
			const precision = bits.take(4) + 1,
				shift = bits.signed(5);
			valid(precision <= 15 && shift >= 0);
			scale = 2 ** shift;
			coef = Array.from({ length: order }, () => bits.signed(precision));
		}
		const method = bits.take(2),
			parts = 1 << bits.take(4),
			size = count / parts;
		valid(method < 2 && Number.isInteger(size) && size > order);
		const bound = 2 ** (width - 1);
		for (let p = 0, i = order; p < parts; p++) {
			const k = bits.take(method + 4),
				verbatim = k === (1 << (method + 4)) - 1,
				raw = verbatim ? bits.take(5) : 0;
			for (; i < (p + 1) * size; i++) {
				let residual: number;
				if (verbatim) residual = raw ? bits.signed(raw) : 0;
				else {
					const r = bits.unary() * 2 ** k + bits.take(k);
					valid(r < 0xffffffff);
					residual = r % 2 ? -(r + 1) / 2 : r / 2;
				}
				let predicted = 0;
				for (let j = 0; j < order; j++) predicted += coef[j] * pcm[i - j - 1];
				const sample = Math.floor(predicted / scale) + residual;
				valid(sample >= -bound && sample < bound);
				pcm[i] = sample;
			}
		}
	}
	if (wasted) for (let i = 0; i < count; i++) pcm[i] <<= wasted;
	return pcm;
}
const rates = [0, 88200, 176400, 192000, 8000, 16000, 22050, 24000, 32000, 44100, 48000, 96000];
export function frame(data: Uint8Array, format: Format, first?: number) {
	const bits = new Bits(data);
	valid(bits.take(15) === 0x7ffc);
	const variable = bits.take(1),
		block = bits.take(4),
		rate = bits.take(4),
		mode = bits.take(4),
		depth = bits.take(3);
	valid(
		block &&
			rate < 15 &&
			mode <= 10 &&
			format.channels === (mode < 8 ? mode + 1 : 2) &&
			(!depth || [0, 8, 12, 0, 16, 20, 24, 32][depth] === format.depth) &&
			!bits.take(1),
	);
	const start = bits.number() * (variable ? 1 : format.block);
	const count =
		block === 1
			? 192
			: block < 6
				? 576 << (block - 2)
				: block < 8
					? bits.take(block === 6 ? 8 : 16) + 1
					: 256 << (block - 8);
	const hz = rate < 12 ? rates[rate] : rate === 12 ? bits.take(8) * 1000 : bits.take(16) * (rate === 14 ? 10 : 1);
	valid(
		(first === undefined || first === start) &&
			(!rate || hz === format.sampleRate) &&
			count <= format.block &&
			(count >= 16 || start + count === format.frames) &&
			start + count <= format.frames &&
			(variable || count === format.block || start + count === format.frames),
	);
	const checksum = headerCRC(data.subarray(0, bits.at / 8));
	valid(bits.take(8) === checksum);
	const left = subframe(bits, count, format.depth + Number(mode === 9));
	const right =
		format.channels === 2 ? subframe(bits, count, format.depth + Number(mode === 8 || mode === 10)) : undefined;
	valid(!bits.take(-bits.at & 7));
	let crc = 0;
	for (let i = 0; i < bits.at / 8; i++) crc = ((crc << 8) & 65535) ^ crc16[(crc >>> 8) ^ data[i]];
	valid(bits.take(16) === crc);
	const bound = 2 ** (format.depth - 1);
	if (right && mode >= 8)
		for (let i = 0; i < count; i++) {
			if (mode === 8) right[i] = left[i] - right[i];
			if (mode === 9) left[i] += right[i];
			if (mode === 10) {
				left[i] += Math.ceil(right[i] / 2);
				right[i] = left[i] - right[i];
			}
			valid(left[i] >= -bound && left[i] < bound && right[i] >= -bound && right[i] < bound);
		}
	return { start, count, bytes: bits.at / 8, pcm: right ? [left, right] : [left] };
}
