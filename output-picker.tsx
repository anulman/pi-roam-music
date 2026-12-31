import { useLayoutEffect, useReducer, useRef, useState } from "react";
import type { DevicePort, DeviceSnapshot, DeviceStatus } from "./device-contract.ts";
import styles from "./player.module.css";

const messages: Record<DeviceStatus, string> = {
	ok: "",
	requested: "",
	gesture: "Tap again to choose an output.",
	unavailable: "Output unavailable. Reopen the player or use system controls.",
	hidden: "Some device details are hidden by the browser.",
	denied: "This browser blocked speaker access. Use system controls.",
	stale: "This output changed. Reopen the player to choose again.",
	unsupported: "Speaker selection isn’t supported here. Use system controls.",
	busy: "Another change is in progress.",
	failed: "Could not change the output. Use system controls.",
};
function outputChoices(s: DeviceSnapshot) {
	const label = s.outputBlocked ? "Choose a speaker" : s.currentOutput || "System default";
	const options = s.canSelectOutput
		? s.devices.filter(
				(row) =>
					row.kind === "output" && row.selectable && (!row.systemDefault || s.outputBlocked || s.currentOutput),
			)
		: [];
	return { label, options };
}
export function OutputPicker({ devices }: { devices: DevicePort }) {
	const [, refresh] = useReducer((n) => n + 1, 0);
	const [notice, setNotice] = useState("");
	const request = useRef(0);
	useLayoutEffect(() => {
		const change = () => {
			setNotice("");
			refresh();
		};
		devices.addEventListener("change", change);
		change();
		return () => {
			request.current++;
			devices.removeEventListener("change", change);
		};
	}, [devices]);
	const snapshot = devices.snapshot();
	const { label, options } = outputChoices(snapshot);
	const row = (
		<>
			Audio output
			<span data-current-output="" dir="auto" title={label}>
				{label}
			</span>
		</>
	);
	async function choose(event: Event, handle?: string) {
		if (!event.isTrusted) return;
		const id = ++request.current;
		const result = await devices.activate(handle ? "output" : "picker", event, handle).catch(() => "failed" as const);
		if (request.current === id) setNotice(messages[result]);
	}
	const canCheck = snapshot.status === "idle" && snapshot.route !== "none";
	const selectable =
		snapshot.canPick ||
		options.length > 0 ||
		canCheck ||
		(snapshot.status === "loading" && snapshot.route !== "none");
	const issue =
		notice ||
		(snapshot.outputBlocked
			? options.length
				? "Choose a speaker, then start playback again."
				: "If speaker selection stays unavailable, check system output and reload."
			: snapshot.status === "denied"
				? messages.denied
				: "");
	return (
		<>
			{selectable ? (
				<details data-audio-output="" className={styles.outputs}>
					<summary
						onClickCapture={(e) => {
							if (canCheck && e.nativeEvent.isTrusted) void devices.refresh();
						}}
					>
						{row}
					</summary>
					<div>
						{snapshot.canPick && (
							<button type="button" onClick={(e) => void choose(e.nativeEvent)}>
								Open system picker
							</button>
						)}
						{options.map((item) => (
							<button key={item.handle} type="button" onClick={(e) => void choose(e.nativeEvent, item.handle)}>
								<span dir="auto">{item.systemDefault ? "System default" : item.label}</span>
							</button>
						))}
					</div>
				</details>
			) : (
				<div data-audio-output="" className={styles.outputRow}>
					{row}
				</div>
			)}
			{issue && <output>{issue}</output>}
		</>
	);
}
