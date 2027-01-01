import { gen, property } from "@anomaly/tear/pbt";
import { LiveCaption } from "../../voice/live-caption.ts";
import assert from "node:assert/strict";

function scenario(events) {
	const ws = {
		readyState: 1,
		close() {
			this.readyState = 3;
		},
	};
	let caption = "";
	const live = new LiveCaption(
		ws,
		(text) => {
			caption = text;
		},
		() => assert.fail("unexpected disconnect"),
	);
	const send = (type, text) =>
		ws.onmessage({ data: JSON.stringify({ type, text }) });
	const words = [];
	let draft = "";
	try {
		send("ready");
		for (const [index, event] of events.entries()) {
			const text = String(index + 1);
			if (event === "close") live.close();
			else {
				if (ws.readyState === 1) {
					if (event === "final") words.push(text);
					draft = event === "final" ? "" : text;
				}
				send(event, text);
			}
			assert.equal(caption, [...words, draft].join(" ").trim());
		}
	} finally {
		live.close();
	}
}
scenario(["interim", "interim", "final", "close", "interim"]);
const changes = gen.constantFrom("interim", "interim", "final", "close");
const result = await property(
	gen.array(changes, { minLength: 1, maxLength: 30 }),
	scenario,
).run({ name: "recorder preview", seed: 314159, maxRuns: 100 });
console.log("preview", result.status, result.runs);
assert.equal(result.runs, 100);
assert.equal(result.status, "passed");
