import { checkValue } from "@earendil-works/pi-roam/v1";
import { BrowseReply, EditReply, InspectReply, Reply, type Request } from "./contract.ts";

export function validRequest(command: Request) {
	if (command.cmd === "search") return true;
	const { cmd, ids, position, to, revision, offset, limit } = command;
	if (cmd === "inspect") return [ids, position, to, revision].every((x) => x === undefined);
	if (offset !== undefined || limit !== undefined) return false;
	if (cmd === "append" || cmd === "insertNext" || cmd === "replace")
		return !!ids?.length && position === undefined && to === undefined;
	if (revision === undefined || ids !== undefined) return false;
	if (cmd === "move") return position !== undefined && to !== undefined;
	return to === undefined && (cmd === "start" || (cmd === "clear" ? position === undefined : position !== undefined));
}

function redact(key: string, value: unknown) {
	if (typeof value !== "string" || key === "id") return value;
	if (/^[A-Z]{1,4}\/[A-Z]{1,4}$/.test(value) && key !== "directory" && key !== "filename") return value;
	const sensitive =
		/[\\/\p{Cc}\p{Cf}<>]|%(?:2f|5c)|(?:bearer|authorization|token|password|secret|api[-_ ]?key|signature)\s*[:= ]|\b[A-Za-z0-9_-]{38,}|(?:sk-|sl\.|ghp_|eyJ)[a-zA-Z0-9._-]{8,}|[\w.+-]+@[\w.-]+\.[\w]+/iu;
	return sensitive.test(value.normalize("NFKC")) ? "[hidden]" : value;
}

export function validateReply(command: Request, value: unknown): Reply {
	if (checkValue(Reply, value)) return { error: "invalid" };
	const response = value as Reply;
	if ("error" in response) return response;
	const schema = command.cmd === "search" ? BrowseReply : command.cmd === "inspect" ? InspectReply : EditReply;
	if (checkValue(schema, response)) return { error: "invalid" };
	if ("entries" in response) {
		const options = command.cmd === "search" ? command.search : command;
		if (response.offset !== (options.offset ?? 0) || response.entries.length > (options.limit ?? 20))
			return { error: "invalid" };
	}
	return JSON.parse(JSON.stringify(response, redact)) as Reply;
}

export function browserReply(command: Request, value: unknown): Reply {
	try {
		if (JSON.stringify(value).length > 32768) return { error: "invalid" };
		return validateReply(command, value);
	} catch {
		return { error: "invalid" };
	}
}

export const requestLimit = 24;
export const trackLimit = 100;
export class Grant {
	#requests: number;
	#remaining: number;
	#charge: (requests: number, tracks: number) => boolean;
	constructor(
		requests = requestLimit,
		remaining = trackLimit,
		charge: (requests: number, tracks: number) => boolean = () => true,
	) {
		this.#requests = requests;
		this.#remaining = remaining;
		this.#charge = charge;
	}

	#handles = new Map<string, string>();
	#seen = new Map<string, string>();
	#revision?: number;
	prepare(command: Request): Request | { error: "invalid" | "budget" | "stale" } {
		if (!validRequest(command)) return { error: "invalid" };
		if (this.#requests <= 0 || !this.#charge(1, 0)) return { error: "budget" };
		this.#requests--;
		if (command.cmd === "search") return this.#remaining ? command : { error: "budget" };
		if (command.revision !== undefined && command.revision !== this.#revision) return { error: "stale" };
		if (!command.ids) return command;
		const ids: string[] = [];
		for (const handle of command.ids) {
			const id = this.#handles.get(handle);
			if (!id) return { error: "stale" };
			ids.push(id);
		}
		return { ...command, ids };
	}
	project(command: Request, value: Reply): Reply {
		const reply = validateReply(command, value);
		if ("error" in reply) return reply;
		if ("revision" in reply) this.#revision = reply.revision;
		if ("entries" in reply) {
			const fresh = new Set(reply.entries.filter((e) => !this.#seen.has(e.id)).map((e) => e.id));
			if (fresh.size > this.#remaining || (fresh.size > 0 && !this.#charge(0, fresh.size)))
				return { error: "budget" };
			this.#remaining -= fresh.size;
			for (const item of reply.entries) {
				let handle = this.#seen.get(item.id);
				if (!handle) {
					handle = crypto.randomUUID();
					this.#seen.set(item.id, handle);
					this.#handles.set(handle, item.id);
				}
				item.id = handle;
			}
		}
		return reply;
	}
}
