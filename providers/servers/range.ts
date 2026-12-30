import { limit } from "../../local.ts";

export class LibraryError extends Error {}
export const badReply = () => new LibraryError("Unexpected response. Check the server URL and library format.");
export type Span = { start: number; count: number; required?: boolean; version?: { tag: string; size: number } };
const page = 256 * 1024;

async function boundedBlob(response: Response, max: number) {
	if (!response.body) throw badReply();
	if (Number(response.headers.get("content-length")) > max)
		throw new LibraryError(`Response exceeds ${max / 1048576} MiB.`);
	const reader = response.body.getReader();
	const chunks: BlobPart[] = [];
	let bytes = 0;
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		bytes += value.byteLength;
		if (bytes > max) {
			await reader.cancel();
			throw new LibraryError(`Response exceeds ${max / 1048576} MiB.`);
		}
		chunks.push(value);
	}
	if (!bytes) throw badReply();
	return new Blob(chunks, { type: response.headers.get("content-type") || "" });
}

export async function receive(response: Response, audio: boolean, span?: Span) {
	try {
		if (response.status === 401 || response.status === 403)
			throw new LibraryError("Access denied. Check your personal token and library permissions.");
		if (!response.ok) throw new LibraryError(`Music server returned ${response.status}. Check your server URL.`);
		if (audio && !/^(audio\/|application\/octet-stream\b)/i.test(response.headers.get("content-type") ?? ""))
			throw badReply();
		if (response.status === 200 && !span?.version && !span?.required) {
			const body = await boundedBlob(response, audio ? limit : 4 * 1024 * 1024);
			return { body };
		}
		if (response.status !== 206 || !span) throw badReply();
		const range = response.headers.get("content-range");
		const tag = response.headers.get("etag");
		const encoding = response.headers.get("content-encoding");
		if (encoding && encoding.toLowerCase() !== "identity") throw badReply();
		const total = Number(range?.split("/")[1]);
		const end = Math.min(span.start + span.count, total);
		if (
			range !== null &&
			(!Number.isSafeInteger(total) || total <= span.start || range !== `bytes ${span.start}-${end - 1}/${total}`)
		)
			throw badReply();
		if (span.version && (tag !== span.version.tag || total !== span.version.size)) throw badReply();
		if (!range || !tag || !/^"[!#-~]{1,512}"$/.test(tag)) {
			if (span.required || total > limit) throw badReply();
			return undefined;
		}
		const n = end - span.start;
		const length = response.headers.get("content-length");
		if (length !== null && Number(length) !== n) throw badReply();
		const body = await boundedBlob(response, n);
		if (body.size !== n) throw badReply();
		return { body, version: { tag, size: total } };
	} finally {
		if (response.body && !response.body.locked) void response.body.cancel().catch(() => {});
	}
}

type Reply = NonNullable<Awaited<ReturnType<typeof receive>>>;
export function stream(
	owner: AbortSignal,
	bytes: number | undefined,
	request: (signal: AbortSignal, span?: Span) => Promise<Reply | undefined>,
) {
	let state: Reply | undefined;
	const required = (bytes ?? 0) > limit;
	return {
		size: 0,
		async resolve(
			signal: AbortSignal,
			route: "range" | "blob" | undefined,
			accepts: (header: Uint8Array) => boolean,
		) {
			owner.throwIfAborted();
			if (route === "blob" && required) throw badReply();
			let first = route === "blob" ? undefined : await request(signal, { start: 0, count: page, required });
			if (!first && !required) first = await request(signal);
			if (!first) throw badReply();
			if (first.version || route === "range") {
				const supported = accepts(new Uint8Array(await first.body.slice(0, 42).arrayBuffer()));
				signal.throwIfAborted();
				owner.throwIfAborted();
				if (supported) {
					state = first;
					return first.version?.size ?? first.body.size;
				}
				if (first.version && first.version.size > limit) throw badReply();
			}
			if (required || route === "range") throw badReply();
			if (first.version) first = await request(signal);
			if (!first || first.version) throw badReply();
			return first.body.slice(0, first.body.size, "audio/flac");
		},
		async read(start: number, count: number, signal: AbortSignal) {
			owner.throwIfAborted();
			if (!state || start + count > (state.version?.size ?? state.body.size)) throw badReply();
			if (start + count <= state.body.size)
				return new Uint8Array(await state.body.slice(start, start + count).arrayBuffer());
			if (!state.version) throw badReply();
			const part = await request(signal, { start, count, version: state.version });
			if (!part?.version) throw badReply();
			return new Uint8Array(await part.body.arrayBuffer());
		},
	};
}
