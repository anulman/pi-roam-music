import assert from "node:assert/strict";
import { test } from "node:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import { issue, libraryId, matches } from "../commands/consent.ts";

const scope = { person: "one", session: "session", conversation: "1", library: crypto.randomUUID() };
test("remember uses one opaque authorization id, never Dropbox ciphertext; no grant for unsaved media", () => {
	assert.equal(libraryId(`${scope.library}.nonce.ciphertext`), scope.library);
	assert.equal(libraryId("bad-id.nonce.data"), undefined);
	assert.equal(issue({ ...scope, library: undefined }), undefined);
	assert.equal(matches(null, scope), false);
	const props = { ...scope, control: () => {} };
	const a = issue(props)!;
	assert.deepEqual(structuredClone(a), a);
	const b = issue(scope)!;
	assert.notEqual(a.id, b.id);
	assert.notEqual(a.browser, b.browser);
	assert.equal(matches(a, scope), true);
	assert.equal(matches({ ...a, id: "" }, scope), false);
});
propTest(
	"receipt never follows a different person, session, conversation or library",
	{ maxRuns: 100 },
	property(
		gen.constantFrom("person", "session", "conversation", "library"),
		gen.int({ min: 0, max: 99999 }),
		(field, n) => {
			const receipt = issue(scope)!;
			assert.equal(matches(receipt, { ...scope, [field]: `changed-${n}` }), false);
		},
	),
);
