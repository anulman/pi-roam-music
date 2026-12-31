import { useLayoutEffect, useReducer, useRef, useState } from "react";
import type { DevicePort, DeviceSnapshot, DeviceStatus } from "./device-contract.ts";
import styles from "./player.module.css";

const messages: Record<DeviceStatus, string> = {
	ok: "Output requested. Check where you hear sound.",
	requested: "Request sent. Check where you hear sound.",
	gesture: "Tap again to choose an output.",
	unavailable: "This output is unavailable. Refresh the list or use system controls.",
	hidden: "Some device details are hidden by the browser.",
	denied: "This browser blocked speaker access. Use system controls.",
	stale: "This output changed. Refresh the list and choose again.",
	unsupported: "Speaker selection isn’t supported here. Use system controls.",
	busy: "Another change is in progress.",
	failed: "Could not change the output. Use system controls.",
};

function describe(s: DeviceSnapshot, count: number) {
	if (s.status === "loading") return "Checking outputs…";
	if (s.outputBlocked)
		return s.canSelectOutput
			? "Choose a speaker, then start playback again."
			: "If speaker selection stays unavailable, check system output and reload.";
	if (s.status === "denied" || s.status === "unsupported" || s.status === "stale") return messages[s.status];
	if (s.status === "hidden" && !count) return messages.hidden;
	if (!count) return "No speakers listed. You can still use the system output.";
	if (s.route === "none") return "Start playback to choose an output.";
	if (!s.canSelectOutput)
		return s.canPick ? "Use the system picker to choose an output." : "Choose the output in system controls.";
	return "";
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
	const outputs = snapshot.devices.filter((item) => item.kind === "output");
	const text = notice || describe(snapshot, outputs.length);
	async function choose(event: Event, handle?: string) {
		if (!event.isTrusted) return;
		const id = ++request.current;
		const result = await devices.activate(handle ? "output" : "picker", event, handle).catch(() => "failed" as const);
		if (request.current === id) setNotice(messages[result]);
	}
	return (
		<details className={styles.outputs}>
			<summary>Audio output</summary>
			<div>
				{snapshot.canPick && (
					<button type="button" onClick={(e) => void choose(e.nativeEvent)}>
						Open system picker
					</button>
				)}
				{outputs.map((item) => (
					<button
						key={item.handle}
						type="button"
						disabled={!snapshot.canSelectOutput || !item.selectable}
						onClick={(e) => void choose(e.nativeEvent, item.handle)}
					>
						<span dir="auto">{item.label}</span>
						{item.requested && <small>Requested</small>}
					</button>
				))}
				<output>{text}</output>
				<button
					type="button"
					disabled={snapshot.status === "loading"}
					onClick={(e) => {
						if (e.nativeEvent.isTrusted) {
							request.current++;
							void devices.refresh();
						}
					}}
				>
					Refresh outputs
				</button>
			</div>
		</details>
	);
}
