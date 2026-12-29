import { libraryId } from "../../commands/consent.ts";
import type { QueueStore, SavedQueue } from "../../queue-memory.ts";
import { deviceStore } from "./vault.ts";

type RecordV1 = { token: string; iv?: Uint8Array<ArrayBuffer>; data?: ArrayBuffer };
const encoder = new TextEncoder();
const scope = (person: string, id: string, token: string) =>
	encoder.encode(JSON.stringify(["anulman.music.queue", 1, person, id, token]));
export async function encodeQueue(key: CryptoKey, person: string, id: string, value: SavedQueue): Promise<RecordV1> {
	const token = crypto.randomUUID();
	if (!value.items.length) return { token };
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const data = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv, additionalData: scope(person, id, token) },
		key,
		encoder.encode(JSON.stringify(value)),
	);
	return { token, iv, data };
}
export async function decodeQueue(key: CryptoKey, person: string, id: string, record: RecordV1) {
	if (!record.data && !record.iv) return;
	if (!record.data || !record.iv || record.data.byteLength > 600000) throw Error("Invalid queue");
	const bytes = await crypto.subtle.decrypt(
		{ name: "AES-GCM", iv: record.iv, additionalData: scope(person, id, record.token) },
		key,
		record.data,
	);
	return JSON.parse(new TextDecoder().decode(bytes)) as SavedQueue;
}
export async function openQueue(person: string, saved: string): Promise<QueueStore> {
	const id = libraryId(saved);
	if (!id || !person) throw Error("Not remembered");
	const address = `queue:${id}`;
	const { key, record } = await deviceStore("readonly", (store) => {
		const device = store.get(id),
			queue = store.get(address);
		return () => ({ key: device.result as CryptoKey, record: queue.result as RecordV1 | undefined });
	});
	if (!key) throw Error("No device key");
	let token = record?.token;
	return {
		initial: record ? await decodeQueue(key, person, id, record) : undefined,
		async write(value) {
			const next = await encodeQueue(key, person, id, value);
			const committed = await deviceStore("readwrite", (store) => {
				const device = store.getKey(id),
					current = store.get(address);
				let wrote = false;
				current.onsuccess = () => {
					if (device.result !== id || current.result?.token !== token) return;
					store.put(next, address);
					wrote = true;
				};
				return () => wrote;
			});
			if (committed) token = next.token;
			return committed;
		},
	};
}
