import {
	arr,
	bool,
	int,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	PersonId,
	Server,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { music } from "../plugin.ts";

const id = str({ pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", max: 36 });
const counter = int({ min: 0, max: Number.MAX_SAFE_INTEGER });
const position = int({ min: 0, max: 2_147_483_647 });
const offset = int({ min: 0, max: 99 });
const entry = { key: id, title: str({ min: 1, max: 160 }), duration: position };
const track = obj({ ...entry, insertedAt: counter });
export const SavedQueue = obj({ queue: arr(track, { max: 100 }), index: offset, pos: position });
export type SavedQueue = Static<typeof SavedQueue>;
export type SharedTrack = Static<typeof track>;
const version = { lease: id, seq: counter, revision: counter, epoch: counter };
export const sharePage = 256 * 1024;
const recording = {
	key: id,
	insertedAt: counter,
	size: int({ min: 1, max: Number.MAX_SAFE_INTEGER }),
	type: str({ pattern: "^(mp3|m4a|m4b|ogg|oga|opus|flac|wav|aac|aif|aiff|weba|caf|audio/[a-z0-9.+-]+)$", max: 127 }),
};
const share = obj({ ...recording, id, expires: counter, mine: bool() });
export type JukeShare = Static<typeof share>;
const publish = obj({ ...recording, guard: id, revision: counter, nonce: id });
export type Publish = Static<typeof publish>;
const page = { id, start: counter, count: int({ min: 1, max: sharePage }) };
const demand = obj({ ...page, request: id });
export type Demand = Static<typeof demand>;
const transfer = obj({ ...page, write: bool(), request: opt(id) });
export type Transfer = Static<typeof transfer>;
const view = obj({
	share: opt(share),
	shareNonce: opt(id),
	...version,
	guard: id,
	admin: bool(),
	manage: bool(),
	allowViewers: bool(),
	barrier: id,
	queue: arr(track, { max: 100 }),
	index: int({ min: -1, max: 99 }),
	pos: position,
	rate: num({ min: 1, max: 1 }),
	at: counter,
	playing: counter,
	joined: counter,
	local: oneOf("paused", "buffering", "playing"),
});
export type JukeView = Static<typeof view>;
const command = obj({
	...version,
	op: oneOf(
		"join",
		"pause",
		"ready",
		"stall",
		"stop",
		"reset",
		"next",
		"previous",
		"seek",
		"replace",
		"append",
		"remove",
		"move",
		"select",
		"ended",
		"clear",
	),
	guard: opt(id),
	barrier: opt(id),
	pos: opt(position),
	index: opt(offset),
	to: opt(offset),
	tracks: opt(arr(obj({ ...entry, insertedAt: opt(counter) }), { max: 100 })),
	duration: opt(position),
});
export type JukeCommand = Static<typeof command>;
export const Jukebox = music.remote(
	"jukebox",
	{
		version: 2,
		params: { session: SessionId, tab: id },
		hostAddress: () => Server(),
		admission: obj({}),
		state: { view, demand: arr(demand, { max: 4 }) },
		methods: {
			share: method(publish, str({ max: 36 })),
			unshare: method(obj({ id }), bool()),
			transfer: method(transfer, str({ max: 128 })),
			time: method(obj({}), counter),
			act: method(command, bool()),
		},
	},
	{ linger: false },
);
export const JukeAction = obj({
	op: oneOf("next", "previous", "seek", "stop", "reset"),
	pos: opt(position),
});
export type JukeAction = Static<typeof JukeAction>;
const ViewerPolicy = obj({ op: oneOf("allow-viewers", "restrict-viewers") });
export const JukeProposal = union([JukeAction, ViewerPolicy]);
export type JukeProposal = Static<typeof JukeProposal>;
export function isPolicy(action: JukeProposal): action is Static<typeof ViewerPolicy> {
	return action.op === "allow-viewers" || action.op === "restrict-viewers";
}
export const JukeRequest = music.remote("jukebox-request", {
	version: 1,
	params: { to: SessionId, person: PersonId },
	hostAddress: () => Server(),
	admission: obj({ from: SessionId }),
	state: {},
	methods: { request: method(obj({ action: JukeProposal }), str()) },
});
export const JukeDecision = music.remote(
	"jukebox-decision",
	{
		version: 1,
		params: { from: SessionId, to: SessionId, card: str({ max: 36 }) },
		hostAddress: () => Server(),
		admission: obj({}),
		state: { allowed: bool(), action: union([nul(), JukeProposal]), revision: counter, epoch: counter },
		methods: {
			answer: method(obj({ approve: bool() }), bool()),
			direct: method(obj({ action: JukeAction, revision: counter, epoch: counter }), bool()),
		},
	},
	{ linger: false },
);
export const JUKE_TOOL = "music_jukebox";
