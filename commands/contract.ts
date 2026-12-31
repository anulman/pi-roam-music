import {
	arr,
	bool,
	evolve,
	int,
	lit,
	method,
	nul,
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
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { Direction } from "../origin.ts";
import { music } from "../plugin.ts";

const offset = int({ min: 0, max: 1_000_000 });
const number = int({ min: 1, max: 9999 });
const revision = int({ min: 0, max: Number.MAX_SAFE_INTEGER });
const handle = str({ pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", max: 36 });
const page = { offset: opt(offset), limit: opt(int({ min: 1, max: 20 })) };
const fields = {
	artist: opt(str({ max: 100 })),
	album: opt(str({ max: 100 })),
	filename: opt(str({ max: 100 })),
	directory: opt(str({ max: 100 })),
	type: opt(str({ max: 100 })),
	disc: opt(number),
	track: opt(number),
};
export const Search = obj({
	...fields,
	...page,
	title: opt(str({ max: 100 })),
	text: opt(str({ max: 100 })),
	sort: opt(oneOf("album", "title", "artist")),
});
const buttons = ["play", "pause", "next", "previous", "talk", "resume"] as const;
const controls = {
	cmd: oneOf(...buttons),
	query: opt(str({ min: 1, max: 100 })),
};
const edits = ["inspect", "replace", "append", "insertNext", "remove", "move", "clear", "start"] as const;
const queue = {
	cmd: oneOf(...edits),
	...page,
	ids: opt(arr(handle, { min: 1, max: 100 })),
	position: opt(offset),
	to: opt(offset),
	revision: opt(revision),
};
export const Control = obj(controls);
export const PlayerTool = obj({
	...controls,
	cmd: oneOf(...buttons, "seek"),
	direction: opt(Direction),
	time: opt(str({ min: 1, max: 64 })),
});
export const Queue = obj(queue);
export const QueueTool = obj({ ...queue, cmd: oneOf(...edits, "replaceAndStart") });
export const Request = union([obj({ cmd: lit("search"), search: Search }), Queue]);
export type Request = Static<typeof Request>;
export const Command = union([Control, Request]);
export type Command = Static<typeof Command>;
export type QueueCommand = Static<typeof Queue>;
const label = str({ max: 100 });
const facet = arr(obj({ value: label, count: offset }), { max: 5 });
const failure = obj({
	error: oneOf(
		"invalid",
		"stale",
		"full",
		"unavailable",
		"ambiguous",
		"no_match",
		"budget",
		"busy",
		"not_shared",
		"unconfirmed",
	),
});
const summary = {
	needsTap: opt(bool()),
	waitingForOutput: opt(bool()),
	revision,
	total: offset,
	current: int({ min: -1, max: 1_000_000 }),
	phase: oneOf("idle", "buffering", "loading", "playing", "paused", "talking", "error"),
};
export const BrowseReply = obj({
	total: offset,
	offset,
	entries: arr(obj({ ...fields, id: handle, title: label }), { max: 20 }),
	facets: obj({ artist: facet, album: facet, directory: facet, type: facet }),
});
export const InspectReply = obj({
	...summary,
	offset,
	entries: arr(obj({ id: handle, position: offset, title: label }), { max: 20 }),
});
export const EditReply = obj(summary);
export const SearchResult = union([failure, BrowseReply]);
export const QueueResult = union([failure, InspectReply, EditReply]);
export const Reply = union([failure, BrowseReply, EditReply, InspectReply]);
export type Reply = Static<typeof Reply>;
export const Saved = obj({ id: handle, browser: handle, library: handle });
export type Saved = Static<typeof Saved>;
export const MusicPermissions = music.remote("permissions", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: { forget: method(obj({ id: handle }), bool()) },
});
export const MusicReceiverV3 = music.remote(
	"receiver-v3",
	{
		version: 3,
		params: { session: SessionId, conversation: ConversationKey, tab: handle },
		hostAddress: () => Server(),
		admission: obj({}),
		state: { guard: str(), pending: str(), revoked: bool() },
		methods: {
			take: method(obj({ id: handle }), union([nul(), Command])),
			enable: method(obj({}), bool()),
			remember: method(Saved, bool()),
			restore: method(Saved, bool()),
			reply: method(obj({ id: handle, value: union([bool(), Reply]) }), bool()),
		},
	},
	{ linger: false },
);
export const MusicReceiverV4 = evolve(MusicReceiverV3, (e) =>
	e.addMethod("receive", obj({ id: handle }), union([nul(), obj({ command: Command, requested: bool() })])),
);
export const MusicReceiver = evolve(MusicReceiverV4, (e) =>
	e.addMethod(
		"deliver",
		obj({ id: handle }),
		union([nul(), obj({ command: Command, requested: bool(), atomic: bool() })]),
	),
);
export const MusicSenderV1 = music.remote("library-sender", {
	version: 1,
	params: { conversation: ConversationKey },
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	state: {},
	methods: {
		select: method(obj({ query: str({ min: 1, max: 100 }) }), union([bool(), nul()])),
		request: method(Request, Reply),
	},
});

export const MusicSenderV2 = evolve(MusicSenderV1, (e) =>
	e
		.addMethod("play", obj({ by: PersonId, query: str({ min: 1, max: 100 }) }), union([bool(), nul()]))
		.addMethod("start", obj({ by: PersonId, command: Queue }), Reply),
);

export const MusicSender = evolve(MusicSenderV2, (e) =>
	e.addMethod("replaceAndStart", obj({ by: PersonId, revision, ids: arr(handle, { min: 1, max: 100 }) }), Reply),
);

export const ACCESS_TOOL = "music_access";
export const AccessRequest = obj({});
export const AccessSender = music.remote("access-request", {
	version: 1,
	params: { conversation: ConversationKey },
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	state: {},
	methods: { offer: method(obj({ author: PersonId }), handle) },
});
export const AccessOffer = music.remote(
	"access-offer",
	{
		version: 1,
		params: { session: SessionId, conversation: ConversationKey, tab: handle },
		hostAddress: () => Server(),
		admission: obj({}),
		state: { card: str({ max: 36 }) },
		methods: { claim: method(obj({ id: handle }), bool()) },
	},
	{ linger: false },
);

export const LOCAL_TOOL = "speech_music";
