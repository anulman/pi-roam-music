function crc(bytes: number[], bits: number, poly: number) {
	let c = 0;
	for (const b of bytes) {
		c ^= b << (bits - 8);
		for (let j = 0; j < 8; j++) c = ((c << 1) ^ (c & (1 << (bits - 1)) ? poly : 0)) & ((1 << bits) - 1);
	}
	return c;
}
export function fixture(count = 4096) {
	const header = new Uint8Array(42);
	header.set([102, 76, 97, 67, 128, 0, 0, 34, 16, 0, 16, 0]);
	const view = new DataView(header.buffer);
	view.setUint32(18, 44100 * 4096 + (1 << 9) + (15 << 4));
	view.setUint32(22, 4096 * 4096);
	const data = [...header];
	for (let i = 0; i < count; i++) {
		const number =
			i < 128
				? [i]
				: i < 2048
					? [192 | (i >> 6), 128 | (i & 63)]
					: [224 | (i >> 12), 128 | ((i >> 6) & 63), 128 | (i & 63)];
		const frame = [255, 248, 201, 24, ...number];
		frame.push(crc(frame, 8, 7), 0, i >> 8, i & 255, 0, 255, 255);
		const c = crc(frame, 16, 0x8005);
		data.push(...frame, c >> 8, c & 255);
	}
	return Uint8Array.from(data);
}
