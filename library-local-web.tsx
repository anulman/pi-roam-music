import { PageConnection, useAction, useHeld, useMe, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { type LocalDemand, LocalFolder, localBatch, localSlots } from "./library-local.ts";
import { FileLost, selectFolder, uploadPage } from "./library-local-picker.ts";

type Folder = Awaited<ReturnType<typeof selectFolder>>;
type Props = { person: string; name: string; reconnect?: string; guard?: string; connected: (id: string) => void };
type Publication = {
	tab: string;
	person: string;
	files: Map<string, File>;
	id?: string;
	setup?: Props & { folder: Folder; failed: () => void };
};
let serving: Publication | undefined;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
function snapshot() {
	return serving;
}
function publish(next?: Publication) {
	serving = next;
	for (const listener of listeners) listener();
}
function end(source: Publication) {
	if (serving !== source) return;
	publish();
	source.setup?.failed();
}
class Sender {
	readonly jobs = new Map<string, AbortController>();
	running = 0;
	resume?: () => void;
	close() {
		this.resume = undefined;
		for (const job of this.jobs.values()) job.abort();
		this.jobs.clear();
	}
	send(source: Publication, pages: LocalDemand[]) {
		for (const [id, controller] of this.jobs)
			if (!pages.some((p) => p.request === id)) {
				controller.abort();
				this.jobs.delete(id);
			}
		this.resume = () => {
			if (serving !== source) return;
			for (const page of pages) {
				if (this.running >= localSlots) break;
				if (this.jobs.has(page.request)) continue;
				const job = new AbortController();
				this.jobs.set(page.request, job);
				this.running++;
				void uploadPage(source.files, page, job.signal)
					.catch((error) => {
						if (!job.signal.aborted && error instanceof FileLost) end(source);
					})
					.finally(() => {
						this.running--;
						this.resume?.();
					});
			}
		};
		this.resume();
	}
}
function Serve({ source }: { source: Publication }) {
	const me = useMe();
	const connected =
		useRegistry(PageConnection) === "connected" && me?.kind === "person" && me.person === source.person;
	const room = useHeld(LocalFolder, connected ? { tab: source.tab } : undefined, ["serving", "demand"]);
	const held = room.kind === "ready" ? room.held : undefined;
	const box = held?.plain;
	const { overlap } = useAction(box);
	const [sender] = useState(() => new Sender());
	const started = useRef(false);
	useLayoutEffect(() => () => sender.close(), [sender]);
	useLayoutEffect(() => {
		if (!connected || room.kind === "unavailable" || room.kind === "failed") return end(source);
		if (!held || !box) return;
		const { serving: id, demand } = held.data;
		const setup = source.setup;
		if (!setup) {
			if (id !== source.id) return end(source);
			sender.send(source, demand);
			return;
		}
		if (started.current) return;
		started.current = true;
		const { folder, name, reconnect, guard, connected: onConnected } = setup;
		const stage = source.tab;
		const total = folder.entries.length;
		async function connect() {
			for (let offset = 0; offset < total; offset += localBatch) {
				if (serving !== source) return;
				const entries = folder.entries.slice(offset, offset + localBatch);
				const reply = await overlap((ctx) => box!.batch({ stage, offset, entries }, ctx));
				if (reply.kind !== "done" || !reply.value) return end(source);
			}
			if (serving !== source) return;
			const reply = await overlap((ctx) =>
				box!.connect(
					{ name, stage, total, manifest: folder.manifest, ...(reconnect ? { reconnect, guard } : {}) },
					ctx,
				),
			);
			if (serving !== source) return;
			if (reply.kind !== "done" || !reply.value) return end(source);
			publish({ tab: source.tab, person: source.person, files: source.files, id: reply.value });
			onConnected(reply.value);
		}
		void connect().catch(() => end(source));
	});
	return null;
}
export function LocalHost() {
	const source = useSyncExternalStore(subscribe, snapshot);
	return source ? <Serve key={source.tab} source={source} /> : null;
}

export function LocalSetup(props: Props) {
	const { person, reconnect, name } = props;
	const current = useSyncExternalStore(subscribe, snapshot);
	const [folder, setFolder] = useState<Folder>();
	const [ignored, setIgnored] = useState(0);
	const [approved, setApproved] = useState(false);
	const [notice, setNotice] = useState("");
	const generation = useRef(0);
	if (current)
		return (
			<small>
				{current.id
					? "This tab is serving a folder. Open another tab to serve a second one."
					: "Connecting folder…"}
			</small>
		);
	if (!("webkitdirectory" in HTMLInputElement.prototype)) return <small>Use a browser with folder selection.</small>;
	const failed = () => {
		setApproved(false);
		setNotice(
			"Could not connect. Check the connection and available slots. If the folder or files changed, create a new private library.",
		);
	};
	return (
		<section>
			<small>
				Serve FLAC, PCM WAV, MP3 and M4A on demand from this tab. Streams require compatible files and player
				support. Choose only recordings you can share, in a folder without links. Keep the tab open and this device
				awake.
			</small>
			<label>
				Choose a library folder
				<input
					type="file"
					multiple
					ref={(el) => {
						el?.toggleAttribute("webkitdirectory", true);
					}}
					onChange={async (event) => {
						const attempt = ++generation.current;
						const files = Array.from(event.currentTarget.files ?? []);
						event.currentTarget.value = "";
						setFolder(undefined);
						setNotice("");
						setApproved(false);
						try {
							const result = await selectFolder(files);
							if (attempt === generation.current) {
								setFolder(result);
								setIgnored(files.length - result.entries.length);
							}
						} catch (error) {
							if (attempt === generation.current)
								setNotice(
									error instanceof Error && error.constructor === Error
										? error.message
										: "Could not inspect folder.",
								);
						}
					}}
				/>
			</label>
			{folder && (
				<>
					<small>
						<bdi>{folder.root}</bdi> · {folder.entries.length} recordings · {ignored} unsupported, hidden or empty
						files skipped. Pi receives titles, types, sizes and a folder metadata fingerprint. People with access
						can read entire recordings.
					</small>
					<details>
						<summary>Review files on this device</summary>
						<pre style={{ maxHeight: 180, overflow: "auto" }}>
							{Array.from(folder.selected.values(), (f) => f.webkitRelativePath).join("\n")}
						</pre>
					</details>
					<label>
						<input
							type="checkbox"
							checked={approved}
							onChange={(event) => setApproved(event.currentTarget.checked)}
						/>{" "}
						{reconnect
							? "I confirm this is the same folder and approve the access list above for"
							: "Serve these recordings privately as"}{" "}
						<bdi>{name}</bdi>
					</label>
					<button
						type="button"
						disabled={!approved}
						onClick={() => {
							if (serving || !approved) return;
							publish({
								person,
								files: folder.selected,
								tab: crypto.randomUUID(),
								setup: { ...props, folder, failed },
							});
						}}
					>
						{reconnect ? "Reconnect folder" : "Serve folder"}
					</button>
				</>
			)}
			{notice && <div role="alert">{notice}</div>}
		</section>
	);
}
