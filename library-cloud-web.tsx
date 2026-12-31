import { useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { useRef, useState } from "react";
import { CloudConnection } from "./library-cloud.ts";

export function CloudSetup({ name, connected }: { name: string; connected: (id: string) => void }) {
	const [tab] = useState(() => crypto.randomUUID());
	const held = useHeld(CloudConnection, { tab }, []);
	const remote = held.kind === "ready" ? held.held.plain : undefined;
	const { run, pending } = useAction(remote);
	const [client, setClient] = useState("");
	const [folder, setFolder] = useState("");
	const [url, setUrl] = useState("");
	const [confirmed, setConfirmed] = useState(false);
	const [error, setError] = useState("");
	const input = useRef<HTMLInputElement>(null);
	async function start() {
		if (!remote || pending) return;
		setError("");
		const result = await run((ctx) => remote.start({ name, client: client.trim(), folder: folder.trim() }, ctx));
		if (result.kind === "done" && result.value) setUrl(result.value);
		else setError("Check your app key, folder and Pi vault, then try again.");
	}
	async function finish() {
		if (!confirmed || !remote || pending || !input.current) return;
		const code = input.current.value.trim();
		if (!code) return;
		input.current.value = "";
		const result = await run((ctx) => remote.finish({ code, appFolder: true }, ctx));
		setConfirmed(false);
		setUrl("");
		if (result.kind === "done" && result.value) connected(result.value);
		else
			setError(
				"Could not confirm connection. Check your libraries, folder and permissions before authorizing again.",
			);
	}
	return (
		<section aria-label="Connect Dropbox library">
			<p>
				In the Dropbox App Console, create a dedicated app with Scoped access → App folder, not Full Dropbox. Choose
				a globally unique app name. Enable only files.metadata.read and files.content.read. Use the public App key,
				never the app secret, a token or a shared link.
			</p>
			<p>
				Choose a private subfolder, not a Dropbox shared folder. Example: enter <code>/Music</code> for{" "}
				<code>Apps/&lt;app name&gt;/Music</code>. You choose the subfolder name. The Pi library name is a separate
				label.
			</p>
			<p>
				Pi stores the connection in its server vault. Only add music you may play and share. Invited people can
				access recordings in this subfolder, including future additions.
			</p>
			<p>
				The subfolder can contain up to 5,000 FLAC, WAV, MP3 or M4A files (10,000 entries, 50 pages). Playback needs
				compatible Audio streaming support.
			</p>
			<label>
				Public app key
				<input
					autoComplete="off"
					maxLength={64}
					value={client}
					disabled={pending || !!url}
					onChange={(e) => setClient(e.currentTarget.value)}
				/>
			</label>
			<label>
				Subfolder in the app folder
				<input
					autoComplete="off"
					placeholder="/My music"
					maxLength={1024}
					value={folder}
					disabled={pending || !!url}
					onChange={(e) => setFolder(e.currentTarget.value)}
				/>
			</label>
			{url ? (
				<>
					<a href={url} target="_blank" rel="noopener noreferrer">
						Authorize on Dropbox
					</a>
					<p>
						Cancel if Dropbox requests Full Dropbox or write access. After approval, open the app folder Dropbox
						created. If your chosen subfolder is missing, create it there before connecting. Return here within
						ten minutes.
					</p>
					<label>
						One-time code
						<input type="password" autoComplete="off" maxLength={4096} ref={input} disabled={pending} />
					</label>
					<label>
						<input
							type="checkbox"
							checked={confirmed}
							disabled={pending}
							onChange={(e) => setConfirmed(e.currentTarget.checked)}
						/>
						I verified App folder only and authorize Pi to serve this subfolder.
					</label>
					<button type="button" disabled={pending || !remote || !confirmed} onClick={finish}>
						Connect privately
					</button>
					<button
						type="button"
						disabled={pending}
						onClick={() => {
							setUrl("");
							setConfirmed(false);
						}}
					>
						Start over
					</button>
				</>
			) : (
				<button
					type="button"
					disabled={!remote || pending || !client.trim() || !folder.trim() || !window.isSecureContext}
					onClick={start}
				>
					Continue with Dropbox
				</button>
			)}
			{!window.isSecureContext && <output>Use HTTPS to connect.</output>}
			{error && <output>{error}</output>}
		</section>
	);
}
