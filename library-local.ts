import { arr, bool, int, method, obj, oneOf, opt, Server, type Static, str } from "@earendil-works/pi-roam/v1";
import { music } from "./plugin.ts";

export const localPage = 256 * 1024;
export const localSlots = 4;
export const localLimit = 10000;
export const localBatch = 100;
const id = str({ pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", max: 36 });
const entry = obj({
	key: id,
	title: str({ min: 1, max: 100 }),
	size: int({ min: 1, max: Number.MAX_SAFE_INTEGER }),
	type: oneOf("flac", "wav", "mp3", "m4a"),
});
const demand = obj({
	key: id,
	request: id,
	start: int({ min: 0, max: Number.MAX_SAFE_INTEGER }),
	count: int({ min: 1, max: localPage }),
});
export type LocalEntry = Static<typeof entry>;
export type LocalDemand = Static<typeof demand>;
export function validRange(size: number, start: number, count: number) {
	return (
		Number.isSafeInteger(start) &&
		start >= 0 &&
		Number.isSafeInteger(count) &&
		count > 0 &&
		count <= localPage &&
		start <= size - count
	);
}
export const LocalFolder = music.remote(
	"library-local",
	{
		version: 1,
		params: { tab: id },
		hostAddress: () => Server(),
		admission: obj({}),
		state: { serving: str({ max: 64 }), demand: arr(demand, { max: localSlots }) },
		methods: {
			batch: method(
				obj({
					stage: id,
					offset: int({ min: 0, max: localLimit - 1 }),
					entries: arr(entry, { min: 1, max: localBatch }),
				}),
				bool(),
			),
			connect: method(
				obj({
					name: str({ min: 1, max: 64 }),
					reconnect: opt(id),
					guard: opt(id),
					manifest: str({ pattern: "^[a-f0-9]{64}$", max: 64 }),
					stage: id,
					total: int({ min: 1, max: localLimit }),
				}),
				str({ max: 64 }),
			),
		},
	},
	{ linger: false },
);
