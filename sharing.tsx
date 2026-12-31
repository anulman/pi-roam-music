import type { SessionId } from "@earendil-works/pi-roam/v1";
import { useAction, useHeld, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect, useState } from "react";
import { Jukebox, type JukeView, type SharedTrack } from "./commands/jukebox.ts";
import type { useRoom } from "./jukebox.tsx";
import { localFormat, selectedFiles } from "./local.ts";
import styles from "./player.module.css";
import type { Player } from "./player.ts";
import type { Track } from "./provider.ts";
import { offered, Sender, streamMime } from "./relay.ts";

type Box = NonNullable<ReturnType<typeof useRoom>["box"]>;
type Props = {
	player: Player;
	session: SessionId;
	person: string;
	view: JukeView;
	box: Box;
	track?: Track;
	remote: boolean;
};
export type Publication = {
	session: SessionId;
	tab: string;
	row: SharedTrack;
	track: Track;
	file: File;
	person: string;
	grant: AbortSignal;
	id?: string;
	sender: Sender;
};

function current(player: Player, p: Publication) {
	return (
		player.available &&
		player.belongsTo(p.person) &&
		!p.grant.aborted &&
		player.pairedWith(p.person) === p.grant &&
		player.pairs(p.session).resolve(p.row, player.library) === p.track &&
		selectedFiles.get(p.track) === p.file
	);
}
function retire(player: Player, p: Publication) {
	if (player.publications.get(p.session) !== p) return;
	player.publications.delete(p.session);
	p.sender.close();
	player.queueViewChanged();
}
export function Publisher({ player, publication: p }: { player: Player; publication: Publication }) {
	const room = useHeld(Jukebox, { session: p.session, tab: p.tab }, ["view", "demand"]);
	const held = room.kind === "ready" ? room.held : undefined;
	const box = held?.plain;
	const { overlap } = useAction(box);
	useLayoutEffect(() => {
		if (player.publications.get(p.session) !== p) return;
		const id = p.id;
		if (!current(player, p) || room.kind === "unavailable" || room.kind === "failed") {
			retire(player, p);
			if (id && box) void overlap((ctx) => box.unshare({ id }, ctx));
			return;
		}
		if (!id || !held || !box) return;
		const { view, demand } = held.data;
		if (view.share?.id !== id || !view.share.mine) return retire(player, p);
		p.sender.serve(
			id,
			demand,
			async (request) => {
				const result = await overlap((ctx) => box.transfer(request, ctx));
				return result.kind === "done" && current(player, p) ? result.value : "";
			},
			(lost) => {
				if (player.publications.get(p.session) !== p) return;
				const pairs = player.pairs(p.session);
				if (lost) {
					pairs.shareMessage = "Sharing stopped. Select the local file again.";
					retire(player, p);
					void overlap((ctx) => box.unshare({ id }, ctx));
				} else {
					pairs.shareMessage = "Could not send a page. Keep this file and page open.";
					player.queueViewChanged();
				}
			},
		);
	});
	return null;
}
function clock(until: number) {
	return new Date(until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
export function Sharing({ player, session, person, view, box, track, remote }: Props) {
	const workspace = useWorkspace(session, ["info"]);
	const name = workspace.kind === "ready" ? workspace.held.data.info.name.trim() : "";
	const { run, overlap } = useAction(box);
	const [confirm, setConfirm] = useState<File>();
	const pairs = player.pairs(session);
	const message = (text: string) => {
		pairs.shareMessage = text;
		player.queueViewChanged();
	};
	const { share, shareNonce, guard, revision } = view;
	const row = view.queue[view.index];
	const file = track && selectedFiles.get(track);
	const type = track && localFormat(track);
	const approve = async (file: File, nonce: string) => {
		setConfirm(undefined);
		const grant = player.pairedWith(person);
		if (!grant || !track || !type || player.publications.has(session)) return;
		const p: Publication = {
			session,
			tab: pairs.tab,
			person,
			grant,
			file,
			track,
			row,
			sender: new Sender(file, grant),
		};
		if (!current(player, p)) return;
		player.publications.set(session, p);
		message("");
		const result = await run((ctx) =>
			box.share({ nonce, key: row.key, insertedAt: row.insertedAt, revision, guard, type, size: file.size }, ctx),
		);
		const id = result.kind === "done" ? result.value : "";
		if (id.length !== 36) {
			retire(player, p);
			message(
				id === "capacity"
					? "The host is at capacity. Try later or pair a local recording."
					: id === "busy"
						? "Another recording is already shared."
						: "Could not confirm sharing. Check access and the queue.",
			);
		} else if (player.publications.get(session) !== p || !current(player, p)) {
			retire(player, p);
			void overlap((ctx) => box.unshare({ id }, ctx));
		} else {
			p.id = id;
			player.queueViewChanged();
		}
	};
	if (remote) return null;
	const notice = pairs.shareMessage && <small role="alert">{pairs.shareMessage}</small>;
	if (share) {
		const title = view.queue.find((t) => t.key === share.key && t.insertedAt === share.insertedAt)?.title;
		return (
			<section className={styles.sharing} data-recording-share="">
				{!offered(view) && <strong>{title}</strong>}
				<small>
					{share.mine ? "Sharing" : "Shared"} until {clock(share.expires)} ·{" "}
					{share.mine ? "Keep the sender page open and connected." : "Requires a connected sender."}
				</small>
				{offered(view) && (
					<small>
						{track
							? "Using your paired recording."
							: streamMime(share.type)
								? "Streams on demand. A seek may wait up to 15 seconds."
								: "Pair your own recording to listen here."}
					</small>
				)}
				{(share.mine || view.admin) && (
					<button
						type="button"
						onClick={async (e) => {
							if (!e.nativeEvent.isTrusted) return;
							const p = player.publications.get(session);
							if (p?.id === share.id) retire(player, p);
							const result = await overlap((ctx) => box.unshare({ id: share.id }, ctx));
							message(
								result.kind === "done" && result.value ? "" : "Could not confirm removal. Check the session.",
							);
						}}
					>
						Stop sharing
					</button>
				)}
				{notice}
			</section>
		);
	}
	if (!file || !view.manage || !shareNonce || workspace.kind !== "ready") return notice || null;
	if (!type) return <small>Unrecognized audio type. Other listeners can pair their own recordings.</small>;
	const pending = player.publications.has(session);
	return (
		<section data-recording-share="" className={styles.sharing}>
			{notice}
			{confirm !== file ? (
				<button
					type="button"
					disabled={pending}
					onClick={(e) => {
						if (e.nativeEvent.isTrusted) setConfirm(file);
					}}
				>
					{pending ? "Starting sharing…" : "Share recording"}
				</button>
			) : (
				<>
					<strong>
						Share {file.name} with {name || `this session (${session.slice(-6)})`}?
					</strong>
					{!streamMime(type) && (
						<small>This format can be shared, but Music can’t stream it here. Readers may still save it.</small>
					)}
					<small>
						Only share files you have permission to distribute. The host and current and future session readers
						can save the file, including tags and artwork. Stopping sharing can’t recall copies.
					</small>
					<small>
						Keep this page open and connected. Requests use your upload bandwidth. One recording per session, with
						up to 2 MiB cached on the host. Access ends in 30 minutes, even during playback.
					</small>
					<div className={styles.actions}>
						<button type="button" onClick={() => setConfirm(undefined)}>
							Cancel
						</button>
						<button
							type="button"
							className={styles.primary}
							onClick={(e) => {
								if (e.nativeEvent.isTrusted) void approve(file, shareNonce);
							}}
						>
							Share for 30 minutes
						</button>
					</div>
				</>
			)}
		</section>
	);
}
