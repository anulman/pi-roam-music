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
const rate = num({ min: 0.5, max: 2 });
const entry = { key: id, title: str({ min: 1, max: 160 }), duration: position };
const track = obj({ ...entry, insertedAt: counter });
export const SavedQueue = obj({ queue: arr(track, { max: 100 }), index: offset, pos: position, rate });
export type SavedQueue = Static<typeof SavedQueue>;
export type SharedTrack = Static<typeof track>;
const version = { lease: id, seq: counter, revision: counter, epoch: counter };
const view = obj({
	...version,
	guard: id,
	admin: bool(),
	manage: bool(),
	allowViewers: bool(),
	barrier: id,
	queue: arr(track, { max: 100 }),
	index: int({ min: -1, max: 99 }),
	pos: position,
	rate,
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
		"rate",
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
	rate: opt(rate),
	index: opt(offset),
	to: opt(offset),
	tracks: opt(arr(obj({ ...entry, insertedAt: opt(counter) }), { max: 100 })),
	duration: opt(position),
});
export type JukeCommand = Static<typeof command>;
export const Jukebox = music.remote(
	"jukebox",
	{
		version: 1,
		params: { session: SessionId, tab: id },
		hostAddress: () => Server(),
		admission: obj({}),
		state: { view },
		methods: {
			time: method(obj({}), counter),
			act: method(command, bool()),
		},
	},
	{ linger: false },
);
export const JukeAction = obj({
	op: oneOf("next", "previous", "seek", "stop", "reset", "rate"),
	pos: opt(position),
	rate: opt(rate),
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
