export type DeviceScope = { session: string; conversation: string };
export type DeviceKind = "input" | "output";
export type DeviceAction = DeviceKind | "start-voice" | "play" | "picker";
export type DeviceStatus =
	| "ok"
	| "hidden"
	| "unavailable"
	| "unsupported"
	| "stale"
	| "denied"
	| "gesture"
	| "requested"
	| "busy"
	| "failed";
export type DeviceRow = {
	handle: string;
	selectable: boolean;
	label: string;
	kind: DeviceKind;
	active: boolean;
	requested: boolean;
	systemDefault?: boolean;
};
export type VoicePhase = "stopped" | "starting" | "active" | "stopping" | "reconnecting";
export type DeviceSnapshot = {
	voice: VoicePhase | "unavailable";
	status: DeviceStatus | "idle" | "loading";
	devices: readonly DeviceRow[];
	route: "none" | "direct" | "shared";
	canPick: boolean;
	canSelectOutput: boolean;
	outputBlocked?: boolean;
	currentOutput?: string;
	canSelectInput: boolean;
	canStartVoice: boolean;
	canPlay: boolean;
};
export interface DevicePort extends EventTarget {
	offer(
		action: DeviceAction,
		scope: DeviceScope,
		handle?: string,
	): ((event: Event) => Promise<DeviceStatus>) | undefined;
	snapshot(scope?: DeviceScope): DeviceSnapshot;
	refresh(): Promise<DeviceStatus>;
	activate(action: DeviceAction, event: Event, handle?: string, scope?: DeviceScope): Promise<DeviceStatus>;
}
export interface VoiceDevices {
	scope: DeviceScope;
	phase(): VoicePhase;
	canStart(): boolean;
	canSelect(): boolean;
	start(event: Event): boolean;
	select(deviceId: string, event: Event): boolean;
}
export interface ProviderDevices extends DevicePort {
	attachVoice(adapter: VoiceDevices, signal: AbortSignal): void;
	changed(scope: DeviceScope): void;
	captured(scope: DeviceScope, deviceId?: string): void;
}
export type QueueResume = {
	subscribe(fn: () => void): () => void;
	playing(): { id: string; agent: boolean } | undefined;
	ready(id: string): boolean;
	play(id: string): boolean;
};
export interface ClientDevices extends DevicePort {
	attachResume?(adapter: QueueResume, signal: AbortSignal): void;
	prepare(event: Event): Promise<DeviceStatus>;
	attachPlayer(
		offer: (scope: DeviceScope) => ((event: Event) => boolean) | undefined,
		signal: AbortSignal,
		scope?: DeviceScope,
	): void;
}
