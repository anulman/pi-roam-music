import { contribute, defineFacet, type PersonId, plugin, sessionOf, Translations } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	PageConnection,
	pageHold,
	useAction,
	useHeld,
	useMe,
	usePageView,
	useRegistry,
	useWorkspace,
	plugin as webPlugin,
} from "@earendil-works/pi-roam/v1/web";
import { usePaneShown } from "@earendil-works/pi-roam/v1/web/layout";
import { preferenceSection } from "@earendil-works/pi-roam/v1/web/preferences";
import {
	type ComposerButtonProps,
	composerPart,
	SessionParts,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { libraryId } from "./commands/consent.ts";
import { installJukeboxCard } from "./commands/jukebox-action.tsx";
import { useHasSavedAccess } from "./commands/saved.tsx";
import {
	AccessIssue,
	AccessPanel,
	AccessSettings,
	AccessStatus,
	CommandControls,
	installAccessCard,
	remount,
} from "./commands/web.tsx";
import { inspect } from "./debug-web.ts";
import type { VoiceActivity } from "./duck.ts";
import { Playback } from "./jukebox.tsx";
import { LocalHost } from "./library-local-web.tsx";
import { LibraryWatch } from "./library-web.tsx";
import { localPlayback, Mini, Music, MusicPanel } from "./music.tsx";
import { installOrigin } from "./origin-web.ts";
import { origins } from "./origins.ts";
import { output, provider } from "./output-pins.ts";
import { AudioClients, AudioSource, Inbox, NpmInbox, serveInbox } from "./output-registry.ts";

import { Player } from "./player.ts";
import { messages, music } from "./plugin.ts";
import { providers as cloud } from "./providers/cloud/index.ts";
import { Memory, RememberContext, useMemory } from "./providers/cloud/remember.tsx";
import { providers as servers } from "./providers/servers/index.ts";

const providers = origins.length ? [...cloud, ...servers] : cloud;
function Note() {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			width="18"
			height="18"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
		>
			<circle cx="5" cy="18" r="3" />
			<circle cx="17" cy="15" r="3" />
			<path d="M8 18V6l12-3v12" />
		</svg>
	);
}

export default defineFacet((host, self) => {
	inspect(host, self);
	const player = new Player();
	pageHold(self, LocalHost);
	pageHold(self, function Watch() {
		return <LibraryWatch player={player} />;
	});
	let shownControls = 0;
	const listeners = new Set<() => void>();
	function subscribeControls(listener: () => void) {
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	}
	function useShownControl(visible: boolean) {
		const shown = usePaneShown() && visible;
		useLayoutEffect(() => {
			if (!shown) return;
			shownControls++;
			for (const notify of listeners) notify();
			return () => {
				shownControls--;
				for (const notify of listeners) notify();
			};
		}, [shown]);
	}

	function AccessHint({ person }: { person: string }) {
		const connected = useSyncExternalStore(player.subscribe, () => player.belongsTo(person));
		return connected ? <small>Manage library access in Settings → Music.</small> : null;
	}
	const panel = new AccessPanel();
	installAccessCard(self, panel);
	const useOrigin = installOrigin(self, player, panel);
	const memory = new Memory(player);
	installJukeboxCard(self);
	pageHold(self, function Listener() {
		return <Playback player={player} />;
	});
	pageHold(self, function SessionPage() {
		const page = usePageView();
		const hasControls = useSyncExternalStore(subscribeControls, () => shownControls > 0);
		const person = usePerson();
		useSyncExternalStore(player.subscribe, player.snapshot);
		const plain = page.kind === "target" && page.face.kind === "view";
		const here = (plain || page.kind === "app") && page.target?.kind === "workspace" ? page.path.at(-1) : undefined;
		const viewed = here?.present && here.kind === SessionWorkspace.name ? sessionOf(here.workspace) : undefined;
		const listening = player.listener?.session;
		const session = viewed ?? listening;
		const target = useWorkspace(listening, ["info"]);
		const name = target.kind === "ready" ? target.held.data.info.name : undefined;
		if (hasControls || !person || (player.library && !player.belongsTo(person))) return null;
		const { indicator } = localPlayback(player);
		const status = indicator === "idle" ? undefined : `Music is ${indicator}${name ? ` in ${name}` : ""}`;
		return (
			<Mini
				player={player}
				person={person}
				session={session}
				icon={<Note />}
				visible={(plain && !!viewed) || !!status}
				titleBar
				status={status}
			/>
		);
	});
	self.contribute(SessionParts, [
		sidePart({
			token: webPlugin("anulman.music").sidePart<undefined>("jukebox"),
			title: messages.message("jukebox"),
			icon: Note,
			component: function Side({ session }) {
				const person = usePerson();
				useShownControl(!!person);
				return person ? (
					<div style={{ padding: 12, overflow: "auto", height: "100%", boxSizing: "border-box" }}>
						<MusicPanel player={player} person={person} session={session}>
							<AccessStatus panel={panel} person={person} session={session} />
							<AccessHint person={person} />
						</MusicPanel>
					</div>
				) : null;
			},
		}),
	]);
	const key = Object.freeze({ audio: output.commit, npmAudio: "0.10", provider });
	const portFor = serveInbox(host);
	let binding: { person: string; port: object; guard: string; close?: () => void } | undefined;
	self.contribute(AudioClients, key);
	pageHold(self, function SharedOutput() {
		const person = usePerson();
		useLayoutEffect(() => () => remount(player), []);
		const git = useRegistry(Inbox),
			npm = useRegistry(NpmInbox);
		const connected = useRegistry(PageConnection) === "connected";
		const source = useHeld(AudioSource, person ? {} : undefined, ["allowed", "guard", "repository"]);
		const port =
			source.kind === "ready" && !(git && npm) ? portFor(git ?? npm, source.held.data.repository) : undefined;
		const active = source.kind === "ready" ? source.held.plain : undefined;
		const guard = source.kind === "ready" ? source.held.data.guard : undefined;
		const allowed = source.kind === "ready" && source.held.data.allowed;
		const { overlap } = useAction(active);
		const epoch = useSyncExternalStore(player.subscribe, player.epoch);
		const bind = useRef<(() => void) | undefined>(undefined);
		useLayoutEffect(() => {
			const prior = binding;
			if (!person || !port || !allowed || !guard) {
				binding = undefined;
				prior?.close?.();
				return;
			}
			if (prior && (prior.person !== person || prior.guard !== guard || prior.port !== port || !player.online))
				prior.close?.();
			const current = { person, port, guard, close: player.pairedWith(person) ? prior?.close : undefined };
			binding = current;

			bind.current = () => {
				if (!player.pairedWith(person))
					current.close = player.bindPort(person, (permission) => port.driver(key, permission));
			};
			return () => {
				bind.current = undefined;
				const close = () => {
					if (binding !== current) return;
					binding = undefined;
					current.close?.();
				};
				queueMicrotask(close);
			};
		}, [person, port, allowed, guard]);
		useLayoutEffect(() => {
			if (epoch !== player.epoch()) return;
			player.transport(connected);
			if (!connected || !person || !port || !allowed || !guard) return;
			player.guard(guard);
			bind.current?.();
		}, [connected, person, port, allowed, guard, epoch]);
		useLayoutEffect(() => {
			const guard = player.checking;
			if (!connected || !active || !guard) return;
			let live = true;
			void overlap((ctx) => active.verify({ guard }, ctx)).then((result) => {
				if (live) player.checked(epoch, result.kind === "done" && result.value);
			});
			return () => {
				live = false;
			};
		}, [connected, active, epoch, overlap]);
		return null;
	});
	const registry = plugin("badlogic.voice").registry<VoiceActivity, VoiceActivity | undefined>("activity", {
		version: 1,
	});
	pageHold(self, function SpeechActivity() {
		const value = useRegistry(registry);
		useLayoutEffect(() => {
			player.speech.activity(value);
		}, [value]);

		return null;
	});
	function end() {
		memory.reset();
		player.disconnect();
	}
	contribute(host, music.id("lifetime"), (live) => {
		live.open(
			async () => {
				window.addEventListener("pagehide", end);
				window.addEventListener("focus", player.lifecycle);
				window.addEventListener("pageshow", player.lifecycle);
				document.addEventListener("visibilitychange", player.lifecycle);
				return player;
			},
			() => {
				window.removeEventListener("pagehide", end);
				window.removeEventListener("focus", player.lifecycle);
				window.removeEventListener("pageshow", player.lifecycle);
				document.removeEventListener("visibilitychange", player.lifecycle);
				player.speech.activity(undefined);
				end();
			},
		);
	});
	function usePerson() {
		const me = useMe();
		const id = me?.kind === "person" ? me.person : undefined;
		useLayoutEffect(() => {
			if ((memory.person && memory.person !== id) || (player.library && (!id || !player.belongsTo(id)))) end();
		}, [id]);
		return id;
	}
	function Settings() {
		const person = usePerson();
		return person ? <Editor key={person} person={person} /> : null;
	}
	function Editor({ person }: { person: string }) {
		const state = useMemory(memory, person);
		return (
			<RememberContext.Provider value={state}>
				<Music player={player} person={person} providers={providers}>
					<AccessSettings panel={panel} person={person} />
				</Music>
			</RememberContext.Provider>
		);
	}
	function Strip({ where }: ComposerButtonProps) {
		const person = usePerson();
		return person ? <StripFor key={person} person={person} where={where} /> : null;
	}
	function StripFor({ person, where }: { person: PersonId; where: ComposerButtonProps["where"] }) {
		useMemory(memory, person);
		const connected = useRegistry(PageConnection) === "connected";
		useSyncExternalStore(player.subscribe, player.snapshot);
		useOrigin(person, where, connected);
		const saved = useHasSavedAccess(person);
		const library = player.library;
		const visible = !!library?.tracks.length || saved || !!where.session;
		useShownControl(visible);
		if (library && !player.belongsTo(person)) return null;
		return (
			<>
				<Mini player={player} person={person} session={where.session} icon={<Note />} visible={visible}>
					{where.session && where.conversation !== undefined && (
						<AccessIssue
							panel={panel}
							person={person}
							session={where.session}
							conversation={where.conversation}
						/>
					)}
				</Mini>
				{!library?.named && !!library?.tracks.length && where.session && where.conversation !== undefined && (
					<CommandControls
						connected={connected}
						player={player}
						panel={panel}
						key={`${person}:${player.generation}`}
						person={person}
						library={library.remembered && memory.person === person ? libraryId(memory.value) : undefined}
						session={where.session}
						conversation={where.conversation}
					/>
				)}
			</>
		);
	}
	preferenceSection(self, { name: "music", title: messages.message("section"), icon: Note, component: Settings });
	composerPart(self, { slot: "controls", part: music.id("player"), component: Strip });
	self.contribute(Translations, messages.translations);
});
