import type { Grant } from "./dropbox.ts";

const codec = new TextEncoder();
const pack = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unpack = (value: string) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
const usage = (person: string) => codec.encode(`anulman.music.dropbox:1:${person}`);
export function deviceKey() {
	return crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
export async function seal(key: CryptoKey, person: string, grant: Grant) {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const data = codec.encode(JSON.stringify(grant));
	try {
		const bytes = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: usage(person) }, key, data);
		return `${pack(iv)}.${pack(new Uint8Array(bytes))}`;
	} finally {
		data.fill(0);
	}
}
export async function unseal(key: CryptoKey, person: string, record: string): Promise<Grant> {
	const [nonce, body, extra] = record.split(".");
	if (!nonce || !body || extra !== undefined) throw Error("Invalid record");
	const bytes = new Uint8Array(
		await crypto.subtle.decrypt(
			{ name: "AES-GCM", iv: unpack(nonce), additionalData: usage(person) },
			key,
			unpack(body),
		),
	);
	try {
		const grant = JSON.parse(new TextDecoder().decode(bytes));
		if (!/^[a-z0-9_-]{5,64}$/i.test(grant.appKey) || typeof grant.refresh !== "string" || grant.refresh.length > 4096)
			throw Error("Invalid record");
		return grant;
	} finally {
		bytes.fill(0);
	}
}

export async function deviceStore<T>(mode: IDBTransactionMode, operation: (keys: IDBObjectStore) => () => T) {
	const db = await new Promise<IDBDatabase>((resolve, reject) => {
		const open = indexedDB.open("anulman.music.device", 1);
		open.onupgradeneeded = () => open.result.createObjectStore("keys");
		open.onblocked = open.onerror = () => reject(Error("Storage unavailable"));
		open.onsuccess = () => resolve(open.result);
	});
	try {
		return await new Promise<T>((resolve, reject) => {
			const tx = db.transaction("keys", mode);
			const read = operation(tx.objectStore("keys"));
			tx.oncomplete = () => resolve(read());
			tx.onabort = () => reject(Error("Storage write failed"));
		});
	} finally {
		db.close();
	}
}
async function store(id: string, operation: "read" | "remove" | CryptoKey): Promise<CryptoKey | undefined> {
	return deviceStore(operation === "read" ? "readonly" : "readwrite", (keys) => {
		const get = operation === "read" ? keys.get(id) : undefined;
		if (operation === "remove") {
			keys.delete(id);
			keys.delete(`queue:${id}`);
		}
		if (typeof operation !== "string") keys.add(operation, id);
		return () => get?.result;
	});
}
export async function encryptGrant(person: string, grant: Grant) {
	const key = await deviceKey();
	const id = crypto.randomUUID();
	const record = await seal(key, person, grant);
	await store(id, key);
	return `${id}.${record}`;
}
export async function readGrant(person: string, saved: string) {
	const id = saved.split(".")[0];
	const key = await store(id, "read");
	if (!key) throw Error("Not saved here");
	return await unseal(key, person, saved.slice(id.length + 1));
}
export function eraseKey(saved: string) {
	return store(saved.split(".")[0], "remove");
}
