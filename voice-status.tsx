import { OffPlugins, type PluginName } from "@earendil-works/pi-roam/v1";
import { homePath, useHeld, useLinkHref, useMe } from "@earendil-works/pi-roam/v1/web";
import { PluginsApp } from "@earendil-works/pi-roam/v1/web/chrome";
import { usePluginInfo } from "@earendil-works/pi-roam/v1/web/kit";
import { useDucking, useSharedOutput } from "./duck-setting.ts";

import type { Player } from "./player.ts";

const voice = "badlogic.voice" as PluginName;
const audio = "anulman.audio" as PluginName;
const names = [voice, audio];
function Recommendation({ state }: { state: "missing" | "disabled" | "incompatible" }) {
	const me = useMe();
	const href = useLinkHref();
	const owner = me?.kind === "person" && me.owner;
	return (
		<small data-audio-recommendation={state}>
			{state === "missing"
				? "Install Pi Audio to play cloud and server tracks."
				: state === "disabled"
					? "Enable Pi Audio to play cloud and server tracks."
					: "Shared playback is unavailable. Check the installed Music and Pi Audio revisions."}{" "}
			{owner ? (
				<>
					{state === "missing"
						? "Use Add plugin with the matching Pi Audio HTTPS commit. "
						: state === "disabled"
							? "Turn on Pi Audio in Plugins. "
							: null}
					<a href={href(homePath([], PluginsApp))}>Open Plugins</a>
				</>
			) : (
				"Ask your Pi owner."
			)}
		</small>
	);
}
export function VoiceStatus({ player, person }: { player: Player; person: string }) {
	const { wanted, ready: loaded, change } = useDucking(player, person);
	const shared = useSharedOutput(player, person);
	const { compatible } = shared;
	const installed = usePluginInfo(names);
	const off = useHeld(OffPlugins, {}, ["names"]);
	const disabled = off.kind === "ready" ? off.held.data.names : undefined;

	const recommendation =
		!installed?.has(voice) || !disabled || disabled.includes(voice) || compatible
			? undefined
			: disabled.includes(audio)
				? "disabled"
				: !installed.has(audio)
					? "missing"
					: "incompatible";
	const manifest = installed?.get(voice)?.info;
	const supported =
		typeof AudioContext === "function" && typeof AudioContext.prototype.createMediaElementSource === "function";
	const ready = player.speech.available && supported;
	const playing = player.phase === "playing" || player.phase === "loading";
	const { enabled } = player.speech;
	const state = player.speech.available
		? "ready"
		: installed === undefined
			? "pending"
			: manifest
				? "manual"
				: "absent";
	const note = {
		pending: "Checking Pi Speech compatibility…",
		absent:
			"Voice mode not detected. In Plugins, enable a Voice mode build with Voice Activity v1. Manual controls still work.",
		manual: "Voice is installed. Use Play for music; speech ducking requires Voice Activity.",

		ready: !supported
			? "This browser lacks Web Audio routing. Use Talk to pause manually."
			: enabled
				? player.playbackGain === 0.2
					? "Speech detected · music reduced"
					: playing && player.playbackGain === undefined
						? "Direct playback · no automatic ducking. Use Talk to pause."
						: "Pi Speech ready · normal volume"
				: playing
					? "Pause first to enable ducking without changing the active audio route."
					: "Pi Speech ready · ducking off",
	}[state];
	return (
		<section data-speech={state}>
			{recommendation ? <Recommendation state={recommendation} /> : null}
			<small aria-live="polite">
				{wanted && !enabled ? "Ducking inactive. " : ""}
				{note}
			</small>
			{player.library?.tracks.length ? (
				<details data-voice-options="">
					<summary>Voice playback</summary>
					<section>
						<button
							type="button"
							role="switch"
							aria-checked={wanted}
							disabled={!loaded || (!wanted && (!ready || playing))}
							onClick={() => change(!wanted)}
						>
							Lower music during speech · {loaded ? (wanted ? "On" : "Off") : "Checking…"}
						</button>
						{compatible && ready && (
							<>
								<button
									type="button"
									data-shared-output
									role="switch"
									aria-checked={shared.opted}
									disabled={!shared.loaded}
									onClick={() => shared.change(!shared.opted)}
								>
									Prepare music when I start Voice · {shared.opted ? "On" : "Off"}
								</button>
								<small>
									{player.waitingForOutput
										? "Waiting for system audio."
										: player.sharedPlaying
											? "Playing through Pi Audio."
											: player.sharedReady
												? "Voice connected. Some tracks still need Play."
												: shared.opted
													? "Start Voice in this tab to prepare playback. This may play up to 125 ms of local silence, never a song."
													: "Use Play to start music separately."}
								</small>
							</>
						)}
						{(player.duckUnsaved || player.sharedUnsaved) && <small>Not saved in this browser.</small>}
					</section>
				</details>
			) : null}
		</section>
	);
}
