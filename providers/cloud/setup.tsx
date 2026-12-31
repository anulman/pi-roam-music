import { useContext, useEffect, useRef, useState } from "react";
import type { SourceProps } from "../../provider.ts";
import { beginDropbox, DropboxError } from "./dropbox.ts";
import { RememberContext } from "./remember.tsx";

export function DropboxSetup({ connect }: SourceProps) {
	const state = useContext(RememberContext);
	const [key, setKey] = useState(state?.memory.key ?? "");
	const [remember, setRemember] = useState(false);
	const [step, setStep] = useState<Awaited<ReturnType<typeof beginDropbox>>>();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const pending = useRef<AbortController | null>(null);
	const rememberedRecord = useRef("");
	const code = useRef<HTMLInputElement>(null);
	useEffect(() => () => pending.current?.abort(), []);

	function reset() {
		pending.current?.abort();
		pending.current = null;
		setStep(undefined);
		setBusy(false);
		setError("");
	}

	async function next() {
		if (pending.current) return;
		const attempt = new AbortController();
		pending.current = attempt;
		setBusy(true);
		setError("");
		try {
			if (step && code.current) {
				const value = code.current.value.trim();
				if (!value) {
					setError("Enter the one-time code from Dropbox.");
					return;
				}
				code.current.value = "";
				const library = await step.complete(value, attempt.signal);
				if (attempt.signal.aborted) return library.dispose?.();
				if (library.remembered && (!rememberedRecord.current || state?.memory.value !== rememberedRecord.current)) {
					library.dispose?.();
					throw new DropboxError("Connection changed. Reconnect Dropbox.");
				}
				pending.current = null;
				setStep(undefined);
				connect(library);
			} else {
				const authorization = await beginDropbox(
					key,
					remember && state
						? async (grant, signal) => {
								rememberedRecord.current = await state.save(grant, signal);
							}
						: undefined,
				);
				if (remember && state && !state.memory.value)
					await state.save({ appKey: key.trim(), refresh: "" }, attempt.signal);
				if (!attempt.signal.aborted) setStep(authorization);
			}
		} catch (e) {
			if (!attempt.signal.aborted) {
				setStep(undefined);
				setError(
					e instanceof DropboxError
						? e.message
						: remember
							? "Could not save. Check Pi and browser storage, or turn off Remember to connect for this tab only."
							: "Couldn’t connect to Dropbox.",
				);
			}
		} finally {
			if (!attempt.signal.aborted) {
				pending.current = null;
				setBusy(false);
			}
		}
	}

	return (
		<div style={{ display: "grid", gap: 8, minWidth: 0 }}>
			{step ? (
				<>
					<small>
						Check that Dropbox grants access to the app folder only. If it says Full Dropbox, cancel. That would
						list your entire account.
					</small>
					<a href={step.url} target="_blank" rel="noopener noreferrer">
						Authorize on Dropbox ↗
					</a>
					<label>
						One-time code <input ref={code} type="password" autoComplete="off" disabled={busy} />
					</label>
					<button type="button" onClick={next} disabled={busy}>
						{busy ? "Reading folder…" : "Confirm App folder and connect"}
					</button>
					<button type="button" onClick={reset}>
						Cancel
					</button>
				</>
			) : (
				<>
					<small>Choose App folder, not Full Dropbox. This personal source reads the entire app folder.</small>
					<details>
						<summary>Connect a Dropbox folder</summary>
						<p>
							In the{" "}
							<a href="https://www.dropbox.com/developers/apps/create" target="_blank" rel="noopener noreferrer">
								Dropbox App Console
							</a>
							, choose Scoped access → App folder. Give your app a globally unique name. Enable only
							files.metadata.read and files.content.read, then copy the public App key.
						</p>
						<p>
							After approval, put audio in the folder Dropbox creates, normally{" "}
							<code>Apps/&lt;app name&gt;</code>. No subfolder is required. Select Refresh Dropbox after adding
							files.
						</p>
						<p>Never paste your app secret. For other folders, use Choose files instead.</p>
					</details>
					<label>
						App key{" "}
						<input
							value={key}
							onChange={(e) => setKey(e.target.value)}
							autoComplete="off"
							autoCapitalize="none"
							spellCheck={false}
							disabled={busy}
						/>
					</label>
					{state && (
						<>
							<label style={{ display: "flex", alignItems: "center" }}>
								<input
									type="checkbox"
									style={{ width: 22, minHeight: 22 }}
									checked={remember}
									onChange={(e) => setRemember(e.currentTarget.checked)}
									disabled={busy}
								/>{" "}
								Remember Dropbox in this browser
							</label>
							<small>
								On a private device only. Saves an encrypted app key and connection for your Pi login. Restores
								on reload without playing or sharing. Replaces any previous saved browser.
							</small>
						</>
					)}
					<button type="button" onClick={next} disabled={busy}>
						Continue
					</button>
				</>
			)}
			{error && <div role="alert">{error}</div>}
		</div>
	);
}
