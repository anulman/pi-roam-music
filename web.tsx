import { contribute, defineFacet, type PluginName, plugin, Translations } from "@earendil-works/pi-roam/v1";
import { PageConnection, pageHold, useAction, useHeld, useMe, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { usePluginInfo } from "@earendil-works/pi-roam/v1/web/kit";
import { preferenceSection } from "@earendil-works/pi-roam/v1/web/preferences";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { libraryId } from "./commands/consent.ts";
import { AccessPanel, AccessSettings, CommandControls } from "./commands/web.tsx";
import { inspect } from "./debug-web.ts";
import type { VoiceActivity } from "./duck.ts";
import { useDucking, useRequestedSettings, useSharedOutput } from "./duck-setting.ts";
import { Mini, Music } from "./music.tsx";
import { LockPolicy } from "./now-playing.tsx";
import { output, provider } from "./output-pins.ts";
import { AudioClients, AudioSource, Inbox, serveInbox } from "./output-registry.ts";

import { Player } from "./player.ts";
import { messages, music } from "./plugin.ts";
import { providers as cloud } from "./providers/cloud/index.ts";
import { Memory, RememberContext, useMemory } from "./providers/cloud/remember.tsx";
import { providers as servers } from "./providers/servers/index.ts";

const audioId = "anulman.audio" as PluginName;
const audioNames = [audioId];
const providers = [...cloud, ...servers];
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
	const panel = new AccessPanel();
	const memory = new Memory(player);
	const key = Object.freeze({ audio: output.commit, provider });
	const portFor = serveInbox(host);
	self.contribute(AudioClients, key);
	pageHold(self, function SharedOutput() {
		const person = usePerson();
		const port = portFor(useRegistry(Inbox));
		const connected = useRegistry(PageConnection) === "connected";
		const source = useHeld(AudioSource, person ? {} : undefined, ["allowed", "absent", "guard"]);
		const info = usePluginInfo(audioNames);
		const absent =
			connected &&
			!!person &&
			source.kind === "ready" &&
			source.held.data.absent &&
			!!info &&
			!info.has(audioId) &&
			!port;
		useLayoutEffect(() => {
			player.standalone(absent);
			return () => player.standalone(false);
		}, [absent]);
		const active = source.kind === "ready" ? source.held.plain : undefined;
		const guard = source.kind === "ready" ? source.held.data.guard : undefined;
		const allowed = source.kind === "ready" && source.held.data.allowed;
		const { overlap } = useAction(active);
		const epoch = useSyncExternalStore(player.subscribe, player.epoch);
		const bind = useRef<(() => void) | undefined>(undefined);
		useLayoutEffect(() => {
			if (!person || !port || !allowed) return;
			let close: (() => void) | undefined;
			bind.current = () => {
				if (!player.pairedWith(person))
					close = player.bindPort(person, (permission) => port.driver(key, permission));
			};
			return () => {
				bind.current = undefined;
				close?.();
			};
		}, [person, port, allowed]);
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
		useLayoutEffect(() => () => player.speech.activity(undefined), []);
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
	pageHold(self, function NowPlayingSession() {
		const person = usePerson();
		return person ? <LockPolicy key={person} player={player} person={person} /> : null;
	});
	function Settings() {
		const person = usePerson();
		return person ? <Editor key={person} person={person} /> : null;
	}
	function Editor({ person }: { person: string }) {
		const state = useMemory(memory, person);
		useSyncExternalStore(player.subscribe, player.snapshot);
		useRequestedSettings(
			player,
			person,
			player.library?.remembered && memory.person === person ? libraryId(memory.value) : undefined,
		);
		return (
			<RememberContext.Provider value={state}>
				<Music
					player={player}
					person={person}
					providers={providers}
					access={<AccessSettings panel={panel} person={person} />}
				/>
			</RememberContext.Provider>
		);
	}
	function Strip({ where }: ComposerButtonProps) {
		const person = usePerson();
		return person ? <StripFor key={person} person={person} where={where} /> : null;
	}
	function StripFor({ person, where }: { person: string; where: ComposerButtonProps["where"] }) {
		useMemory(memory, person);
		const connected = useRegistry(PageConnection) === "connected";
		const ducking = useDucking(player, person);
		useSharedOutput(player, person);

		useRequestedSettings(
			player,
			person,
			player.library?.remembered && memory.person === person ? libraryId(memory.value) : undefined,
		);
		if (!ducking.ready || !person || !player.belongsTo(person) || !player.library?.tracks.length) return null;
		return (
			<>
				<Mini player={player} person={person} icon={<Note />} />
				{where.session && where.conversation !== undefined && (
					<CommandControls
						connected={connected}
						player={player}
						panel={panel}
						key={`${person}:${player.generation}`}
						person={person}
						library={player.library.remembered && memory.person === person ? libraryId(memory.value) : undefined}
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
