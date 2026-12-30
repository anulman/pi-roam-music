import { useEffect, useRef, useState } from "react";
import { origins } from "../../origins.ts";
import type { SourceProps } from "../../provider.ts";
import { LibraryError, openLibrary, type Server, servers } from "./library.ts";

export function setupFor(kind: Server) {
	return function ServerSetup({ connect, supports }: SourceProps) {
		const address = useRef<HTMLInputElement>(null);
		const token = useRef<HTMLInputElement>(null);
		const pending = useRef<AbortController | null>(null);
		const [busy, setBusy] = useState(false);
		const [error, setError] = useState("");
		useEffect(() => () => pending.current?.abort(), []);

		async function open() {
			if (pending.current || !address.current || !token.current) return;
			const request = new AbortController();
			pending.current = request;
			setError("");
			setBusy(true);
			try {
				if (!URL.canParse(address.current.value) || !origins.includes(new URL(address.current.value).origin))
					throw new LibraryError("Choose an approved server origin.");
				const library = openLibrary(
					kind,
					address.current.value,
					token.current.value.trim(),
					request.signal,
					supports,
				);
				token.current.value = "";
				const result = await library;
				if (request.signal.aborted) return result.dispose?.();
				pending.current = null;
				connect(result);
			} catch (e) {
				if (!request.signal.aborted)
					setError(
						e instanceof LibraryError ? e.message : "Could not read the library. Check the server and retry.",
					);
			} finally {
				if (pending.current === request) {
					pending.current = null;
					setBusy(false);
				}
			}
		}

		function cancel() {
			pending.current?.abort();
			pending.current = null;
			setBusy(false);
		}

		if (!origins.length)
			return (
				<small>
					Ask the Pi owner to allow your server’s HTTPS origin in Music’s origins.ts before connecting. This keeps
					other sites blocked.
				</small>
			);
		return (
			<div style={{ display: "grid", gap: 8, minWidth: 0 }}>
				<label>
					Server URL{" "}
					<input
						ref={address}
						type="url"
						autoCapitalize="none"
						autoComplete="off"
						spellCheck={false}
						placeholder="https://music.example.org"
						disabled={busy}
					/>
				</label>
				<label>
					{servers[kind].credential} <input ref={token} type="password" autoComplete="off" disabled={busy} />
				</label>
				<small>
					Only use a server you trust. Your key goes directly to this URL and stays in memory for this tab.
				</small>
				{kind === "navidrome" && <small>Requires OpenSubsonic API keys and form POST.</small>}
				{kind === "jellyfin" && <small>Use your own user token, not a server API key.</small>}
				{kind === "plex" && (
					<small>
						Use a personal server URL, not the Plex web app. Your Plex token grants broad account access.
					</small>
				)}
				{busy ? (
					<button type="button" onClick={cancel}>
						Cancel loading
					</button>
				) : (
					<button type="button" onClick={open}>
						Connect
					</button>
				)}
				{error && <div role="alert">{error}</div>}
			</div>
		);
	};
}
