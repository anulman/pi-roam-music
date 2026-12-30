# Pair a custom driver with a private Music build

For normal playback, [install the matching Audio commit](./README.md#install). Music has no built-in player or runtime driver picker. Installing a folder with the right plugin name does not authorize playback.

## Build a pair without Voice

Use a disposable Pi Roam 1.12 profile. Fork Music and its [matching Audio source](./output-pins.ts). Keep the licenses and notices. These forks replace the original plugins in this profile. Do not install both copies. Leave the shared Voice adapter out of this example.

1. Keep the manifest names `anulman.audio` and `anulman.music`. Choose two distinct HTTPS Git URLs for your forks. Install reviewed commits in the test profile to learn the repository keys. In Roam's `pi__control__plugins__sources({})` result, match each `running.url` and record its `repository` value. These keys identify the sources, not the manifest names.
2. In Audio's `distribution.ts`, set `repository` and `address` to your Audio key and URL. Restrict `distributionURL` to exactly your two URLs. Keep `server.ts` source checks and the `routes.ts` and `route.ts` binding checks. Keep the `media-src` permission for `blob:` in `stream-http.ts` if you use object URLs.
3. Adapt `createDriver` in Audio's `driver.ts`. For a first test, replace the client's `dispatch` property with this rule to reject explicit non-WAV starts:

   ```ts
   dispatch(command: DriverCommand) {
       if (command.type === "play" && command.selection?.current.mime !== "audio/wav") return false;
       return player.dispatch(command);
   },
   ```

   This tests the binding. It does not filter automatic track changes or validate file contents. Commit Audio first.
4. In Music's `output-pins.ts`, set `output.id`, `output.url`, and `output.commit` to the Audio key, URL, and full commit hash. In `output-registry.ts`, set the inbox name to `client-inbox-` followed by the **Music** repository key. Keep the `anulman.audio.routes` type check and `audio-source.ts` intact. Commit Music.
5. Install the new Audio and Music commits by exact URL and hash, Audio first. Each Audio change needs a new Music pin. `requires` guides Roam's switches. It does not verify a driver.

## Check the handoff

- With one local WAV, press **Play library from start**, then **Pause**. Expect one native player. Repeat with a lone MP3. The example rejects the start before playback.
- Remove Audio or install a different Audio commit. Music should show setup guidance instead of starting a second player. Restore the paired commits. Nothing should play until you press **Play**.
- Run `npm test` in the Music checkout. `test/port.test.ts` covers the private inbox and stale bindings. `test/tear/pins.tear.ts` checks source changes with `npm run test:tear`.

For a different renderer, implement the [driver contract](./driver-contract.ts) behind the same binding. Use the original occurrence IDs, publish snapshots through `change`, and honor cancellation on every read. Report command acceptance separately from playback state. Release media and ignore late work when the binding ends. Music owns the queue and source credentials. Music passes authorized items to the driver, not a library listing. Review both plugins before installation. Source checks do not sandbox code on the page.
