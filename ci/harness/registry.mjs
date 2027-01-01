import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	mkdtempSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";
import pins from "../matched.json" with { type: "json" };

export async function registry(t) {
	assert.equal(process.env.GIT_ALLOW_PROTOCOL, "file");
	const data = new Map();
	const http = createServer((request, response) => {
		const item = data.get(decodeURIComponent(request.url.slice(1)));
		if (request.method !== "GET" || request.headers.authorization || !item) {
			response.writeHead(404).end("{}");
			return;
		}
		const binary = Buffer.isBuffer(item);
		response.setHeader(
			"content-type",
			binary ? "application/octet-stream" : "application/json",
		);
		response.end(binary ? item : JSON.stringify(item));
	});
	http.listen(0, "127.0.0.1");
	await once(http, "listening");
	t.after(() => http.close());
	const origin = `http://127.0.0.1:${http.address().port}/`;
	process.env.npm_config_registry = origin;
	const cache = mkdtempSync(join(tmpdir(), "packages-"));
	const git = {},
		npm = {};
	const roles = Object.keys(pins);
	process.env.GIT_CONFIG_COUNT = String(roles.length);
	for (const [index, role] of roles.entries()) {
		const url = `https://github.com/anulman/pi-roam-${role}`;
		process.env[`GIT_CONFIG_KEY_${index}`] =
			`url.file://${realpathSync(role)}.insteadOf`;
		process.env[`GIT_CONFIG_VALUE_${index}`] = url;
		git[role] = `${url}@${pins[role]}`;
	}
	function pack(role, bump = false) {
		const work = join(cache, role);
		if (!bump) {
			mkdirSync(work);
			const archive = execFileSync("git", ["-C", role, "archive", "HEAD"], {
				maxBuffer: 32 * 1024 * 1024,
			});
			execFileSync("tar", ["xf", "-", "-C", work], { input: archive });
		}
		const file = join(work, "package.json");
		const pkg = JSON.parse(readFileSync(file));
		const name = pkg.name;
		assert.equal(name, `pi-roam-${role}`);
		assert.ok(!pkg.dependencies && !pkg.optionalDependencies);
		if (bump) {
			const next = pkg.version.replace(/\d+$/, (patch) =>
				String(Number(patch) + 1),
			);
			for (const path of [file, join(work, "plugin.json")]) {
				const manifest = JSON.parse(readFileSync(path));
				manifest.version = next;
				writeFileSync(path, JSON.stringify(manifest));
			}
			pkg.version = next;
		} else {
			npm[role] = `npm:${name}@^${pkg.version}`;
			data.set(name, { name, versions: {} });
		}
		const { version } = pkg;
		const filename = execFileSync(
			"npm",
			[
				"pack",
				"--offline",
				"--silent",
				"--ignore-scripts",
				"--pack-destination",
				cache,
			],
			{ cwd: work, encoding: "utf8" },
		).trim();
		const bytes = readFileSync(join(cache, filename));
		const path = `${name}/-/${filename}`;
		data.set(path, bytes);
		const dist = {
			tarball: origin + path,
			integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
		};
		const row = data.get(name);
		row.versions[version] = { ...pkg, dist };
		row["dist-tags"] = { latest: version };
		return version;
	}
	for (const role of ["audio", "music", "devices"]) pack(role);
	// npm resolves even omitted development tools. There are no runtime dependencies.
	for (const role of roles) {
		const pkg = JSON.parse(readFileSync(`${role}/package.json`));
		assert.ok(!pkg.dependencies && !pkg.optionalDependencies);
		for (const [name, version] of Object.entries(pkg.devDependencies ?? {})) {
			if (!data.has(name))
				data.set(name, {
					name,
					versions: {},
					"dist-tags": { latest: version },
				});
			data.get(name).versions[version] = { name, version };
		}
	}
	return { git, npm, bump: (role) => pack(role, true) };
}
