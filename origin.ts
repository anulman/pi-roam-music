import {
	bool,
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
export const Action = oneOf("pause", "resume", "talk", "next", "previous");
export type Action = Static<typeof Action>;
const Offer = obj({ nonce: key, id: key, action: Action });
export type Offer = Static<typeof Offer>;
export const Origin = music.remote(
	"private-player",
	{
		version: 1,
		params: { session: SessionId, conversation: ConversationKey, page: key },
		hostAddress: () => Server(),
		admission: obj({}),
		state: {},
		methods: {
			listen: method(obj({ listener: key }), union([Offer, nul()])),
			receipt: method(obj({ listener: key, id: key, ok: bool() }), bool()),
		},
	},
	{ linger: false },
);
export const OriginDispatch = music.remote("origin-dispatch", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	state: {},
	methods: {
		send: method(
			obj({
				conversation: ConversationKey,
				person: PersonId,
				signIn: SignInId,
				page: key,
				nonce: key,
				grant: opt(key),
				action: Action,
			}),
			bool(),
		),
	},
});
