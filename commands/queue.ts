import { checkValue } from "@earendil-works/pi-roam/v1";
import type { Grant } from "./access.ts";
import { type Command, Control, type Reply, type Request } from "./contract.ts";

export function personal(persons: readonly string[], person: string) {
	return persons.length === 1 && persons[0] === person;
}

type Pending = {
	id: string;
	command: Command;
	requested: boolean;
	atomic: boolean;
	taken: boolean;
	until: number;
	finish: (reply?: Reply | boolean) => void;
};
type Channel = { allowed: () => boolean; notify: (id: string) => void; pending?: Pending; grant: Grant };

function post(receiver: Channel, command: Command, signal?: AbortSignal, requested = false, atomic = false) {
	return new Promise<Reply | boolean | null>((resolve) => {
		const id = crypto.randomUUID();
		const cancel = () => finish();
		const timer = setTimeout(cancel, 4000);
		function finish(value?: Reply | boolean) {
			if (receiver.pending?.id !== id) return;
			clearTimeout(timer);
			signal?.removeEventListener("abort", cancel);
			resolve(value ?? (receiver.pending.taken ? null : false));
			delete receiver.pending;
		}
		receiver.pending = { id, command, requested, atomic, taken: false, until: performance.now() + 4000, finish };
		signal?.addEventListener("abort", cancel, { once: true });
		receiver.notify(id);
	});
}

export function channels() {
	const active = new Map<string, Channel>();
	return {
		has: (key: string) => active.has(key),
		connect(key: string, allowed: () => boolean, notify: (id: string) => void, grant: Grant) {
			if (active.has(key) || !allowed()) return;
			const receiver: Channel = { allowed, notify, grant };
			active.set(key, receiver);
			function pending(id: string) {
				const item = receiver.pending;
				if (!item || item.id !== id) return;
				if (!allowed() || performance.now() >= item.until) {
					item.finish();
					return;
				}
				return item;
			}
			function deliver(id: string, legacy = false) {
				const item = pending(id);
				if (!item || item.taken || (legacy && item.atomic)) return null;
				item.taken = true;
				return { command: item.command, requested: item.requested, atomic: item.atomic };
			}
			function receive(id: string) {
				const item = deliver(id, true);
				return item && { command: item.command, requested: item.requested };
			}
			return {
				deliver,
				receive,
				take: (id: string) => receive(id)?.command ?? null,
				reply(id: string, value: Reply | boolean) {
					const item = pending(id);
					if (!item?.taken) return false;
					const control = !checkValue(Control, item.command);
					if (control !== (typeof value === "boolean")) return false;
					item.finish(typeof value === "boolean" ? value : receiver.grant.project(item.command as Request, value));
					return true;
				},
				close() {
					if (active.get(key) !== receiver) return;
					active.delete(key);
					receiver.pending?.finish();
				},
			};
		},
		async select(key: string, query: string, signal?: AbortSignal, requested = false) {
			const receiver = active.get(key);
			if (!receiver?.allowed() || receiver.pending || signal?.aborted) return false;
			if (!query.trim()) return false;
			const receipt = await post(receiver, { cmd: "play", query }, signal, requested);
			return typeof receipt === "boolean" ? receipt : null;
		},
		async request(
			key: string,
			command: Request,
			signal?: AbortSignal,
			requested = false,
			atomic = false,
		): Promise<Reply> {
			const receiver = active.get(key);
			if (!receiver?.allowed()) return { error: "not_shared" };
			if (signal?.aborted) return { error: "unavailable" };
			if (receiver.pending) return { error: "busy" };
			if (atomic && (!requested || command.cmd !== "replace" || command.revision === undefined))
				return { error: "unavailable" };
			const prepared = receiver.grant.prepare(command);
			if ("error" in prepared) return prepared;
			const reply = await post(
				receiver,
				prepared,
				signal,
				requested && (atomic || prepared.cmd === "start"),
				atomic,
			);
			return reply === null || typeof reply === "boolean" ? { error: "unconfirmed" } : reply;
		},
	};
}
