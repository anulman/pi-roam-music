import type { Provider } from "../../provider.ts";
import { DropboxSetup } from "./setup.tsx";

export const providers: Provider[] = [{ id: "dropbox", name: "Dropbox", Setup: DropboxSetup }];
