import type * as Audio from "../../audio/contract.web.ts";
import type * as Driver from "../../audio/duplex/duplex-contract.ts";
import type * as Speech from "../../voice/voice/audio-contract.ts";
import type { OutputParticipant } from "../../voice/voice/output.ts";
import type { DriverPort } from "../../music/driver-contract.ts";

declare const participant: Audio.Participant;
declare const port: Audio.ClientPort;
participant satisfies OutputParticipant;
port satisfies DriverPort;

type Assert<T extends true> = T;
type Equivalent<X, Y> = [X, Y] extends [Y, X] ? true : false;
export type Contracts = [
  Assert<Equivalent<Driver.DuplexDriver, Speech.DuplexDriver>>,
  Assert<Equivalent<Driver.DuplexCommand, Speech.DuplexCommand>>,
  Assert<Equivalent<Driver.DuplexEvent, Speech.DuplexEvent>>,
];
