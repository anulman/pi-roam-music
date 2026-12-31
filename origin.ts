import {
	bool,
	evolve,
	int,
	method,
	nul,
	obj,
	oneOf,
	opt,
	PersonId,
	plugin,
	Server,
	SessionId,
	SignInId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { music } from "./plugin.ts";

export const Attachment = plugin("anulman.devices").registry<
	never,
	{
		current(session: SessionId, person: PersonId): { valid(): boolean; attachment: string } | undefined;
	}
>("attachment", { version: 1 });
export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const key = str({ pattern: uuid.source, max: 36 });
export const Direction = oneOf("to", "forward", "backward");
const Transport = oneOf("pause", "resume", "talk", "next", "previous");
const Seek = obj({ seek: Direction, seconds: int({ min: 0, max: Number.MAX_SAFE_INTEGER }) });
export const Action = union([Transport, Seek]);
export type Action = Static<typeof Action>;
const offer = { nonce: key, id: key };
const Offer = obj({ ...offer, action: Action });
export type Offer = Static<typeof Offer>;
export const OriginV1 = music.remote(
	"private-player",
	{
		version: 1,
		params: { session: SessionId, conversation: ConversationKey, page: key },
		hostAddress: () => Server(),
		admission: obj({}),
		state: {},
		methods: {
			listen: method(obj({ listener: key }), union([obj({ ...offer, action: Transport }), nul()])),
			receipt: method(obj({ listener: key, id: key, ok: bool() }), bool()),
		},
	},
	{ linger: false },
);
export const Origin = evolve(OriginV1, (e) =>
	e.addMethod("listenWithSeek", obj({ listener: key }), union([Offer, nul()])),
);
const destination = {
	conversation: ConversationKey,
	person: PersonId,
	signIn: SignInId,
	page: key,
	nonce: key,
	grant: opt(key),
};
const Dispatch = obj({ ...destination, action: Action });
export type Dispatch = Static<typeof Dispatch>;
export const OriginDispatchV1 = music.remote("origin-dispatch", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	state: {},
	methods: { send: method(obj({ ...destination, action: Transport }), bool()) },
});
export const OriginDispatch = evolve(OriginDispatchV1, (e) =>
	e.addMethod("seek", obj({ ...destination, action: Seek }), bool()),
);
