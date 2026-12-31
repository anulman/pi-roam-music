import {
	arr,
	bool,
	int,
	method,
	nul,
	obj,
	oneOf,
	opt,
	PersonId,
	Server,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { music } from "./plugin.ts";

const id = str({ min: 36, max: 36, pattern: "^[a-f0-9-]+$" });
const named = obj({
	id,
	name: str({ max: 64 }),
	kind: oneOf("local", "dropbox"),
	owner: PersonId,
	online: bool(),
	guard: id,
	epoch: id,
	grants: opt(arr(PersonId, { max: 64 })),
});
export type NamedLibrary = Static<typeof named>;
const label = str({ max: 100 });
const entry = obj({
	id,
	title: label,
	artist: opt(label),
	album: opt(label),
	type: str({ max: 127 }),
	size: int({ min: 1, max: Number.MAX_SAFE_INTEGER }),
});
export type Entry = Static<typeof entry>;
const page = obj({ catalog: id, total: int({ max: 10000, min: 0 }), items: arr(entry, { max: 100 }) });
export type CatalogPage = Static<typeof page>;
export const Libraries = music.remote(
	"libraries",
	{
		version: 1,
		params: { tab: id },
		hostAddress: () => Server(),
		admission: obj({}),
		state: { libraries: arr(named) },
		methods: {
			retire: method(obj({ catalog: id }), bool()),
			grant: method(obj({ id, guard: id, person: PersonId, allow: bool() }), bool()),
			remove: method(obj({ id, guard: id }), bool()),
			browse: method(
				obj({ id, epoch: id, catalog: opt(id), offset: int({ min: 0, max: 9999 }) }),
				union([page, nul()]),
			),
		},
	},
	{ linger: false },
);
