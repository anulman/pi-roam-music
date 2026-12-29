import type { Driver, DriverCommand, Selection, Snapshot } from "../driver-contract.ts";
import type { Player } from "../player.ts";
export class Output extends EventTarget {
	declare addEventListener: Driver["addEventListener"];
	readonly live = new AbortController();
	readonly signal = this.live.signal;
	commands: DriverCommand[] = [];
	items?: Selection;
	state: Snapshot = { phase: "idle", position: 0, duration: 0, seekable: false, prepared: false };
	snapshot() {
		return this.state;
	}
	report(phase: Snapshot["phase"], position = this.state.position) {
		this.state = {
			...this.state,
			phase,
			id: this.items?.current.id,
			position,
			duration: 250,
			seekable: !!this.items,
		};
		this.dispatchEvent(new CustomEvent("change", { detail: this.state }));
	}
	dispatch(cmd: DriverCommand) {
		this.commands.push(cmd);
		switch (cmd.type) {
			case "configure":
				return true;
			case "queue":
				this.items = cmd.selection;
				return true;
			case "play":
				this.items = cmd.selection;
				this.report("playing", cmd.offset);
				break;
			case "next":
			case "previous": {
				const current = this.items?.[cmd.type];
				if (!current) return false;
				this.items = { current };
				this.report(this.state.phase, 0);
				break;
			}
			case "stop":
				this.items = undefined;
				this.report("idle", 0);
				break;
			case "pause":
				this.report("paused");
				break;
			case "seek":
				this.report(this.state.phase, cmd.position);
				break;
		}
		return true;
	}
}
export function bind(p: Player, person = "owner") {
	const out = new Output();
	p.bindPort(person, () => out);
	return out;
}
