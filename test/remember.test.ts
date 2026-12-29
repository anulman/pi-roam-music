import assert from "node:assert/strict";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import { deviceKey, seal, unseal } from "../providers/cloud/vault.ts";

propTest(
	"remembered grant restores exactly for its person and device",
	{ maxRuns: 100 },
	property(gen.int({ min: 0, max: 99 }), gen.string({ maxLength: 50 }), async (id, suffix) => {
		const person = `person-${id}`;
		const grant = { appKey: `testing${id}`, refresh: `test-grant-${suffix}` };
		const key = await deviceKey();
		assert.equal(key.extractable, false);
		const saved = await seal(key, person, grant);
		assert.equal(saved.includes(grant.refresh), false);
		assert.deepEqual(await unseal(key, person, saved), grant);
		await assert.rejects(unseal(key, `${person}-other`, saved));
		await assert.rejects(unseal(await deviceKey(), person, saved));
	}),
);
