import type { Provider } from "../../provider.ts";
import { type Server, servers } from "./library.ts";
import { setupFor } from "./setup.tsx";

export const providers: Provider[] = (Object.keys(servers) as Server[]).map((id) => ({
	id,
	name: servers[id].name,
	Setup: setupFor(id),
}));
