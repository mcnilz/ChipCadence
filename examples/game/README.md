# Room music and effects in a TypeScript game

The [client](audio.ts) preloads two looping songs and a door effect. The [example page](index.html) starts audio on a click. Fade out the harbour bass, restore it, then change rooms. The music crossfades for one second while a door opens. In the cave the same control changes the drums. Stop music during a door sound to hear the effect finish independently.

To try it in the ChipCadence checkout, run `npm.cmd run release`, then `npm.cmd run serve` and open [the game example](http://127.0.0.1:4173/game/). The generated `artifacts/game/` can also be hosted as a standalone directory on localhost or HTTPS.

## Integrate with Adventure Chat

These are consumer-side steps for the existing TypeScript and ASP.NET Core layout. They require no new server endpoint, CDN, world schema change or JS bundler. Use Node.js 22, 24 or 26 for the build.

1. In `src/AdventureChat.Client`, put the archive in `vendor/`. Install it, then copy the example adapter and asset script into the client once. Keep the archive, package manifest and lockfile together in version control. The dependency is MIT, with zero runtime dependencies and no install hooks. TypeScript is only needed to compile your client.

   ```powershell
   npm.cmd install --ignore-scripts .\vendor\chipcadence-0.1.0.tgz
   Copy-Item .\node_modules\chipcadence\examples\game\audio.ts .\src\audio.ts
   Copy-Item .\node_modules\chipcadence\examples\game\copy-audio.mjs .\scripts\copy-audio.mjs
   ```

2. Append the asset copy after the existing library copy in the client's build script. [copy-audio.mjs](copy-audio.mjs) copies the JS module tree and license, then bundles the three selected YAML documents as standalone text files. The `.txt` extension lets a static server return the YAML as plain text. Adjust the trusted file list for your own songs.

   ```json
   "build": "tsc && node scripts/copy-libs.js && node scripts/copy-audio.mjs ../AdventureChat.Server/wwwroot"
   ```

3. Add this import map to `AdventureChat.Server/wwwroot/index.html` **before** the first module script. TypeScript resolves the npm imports during compilation. The browser uses this map at runtime.

   ```html
   <script type="importmap">
     {
       "imports": {
         "chipcadence": "./js/lib/chipcadence/index.js",
         "chipcadence/browser": "./js/lib/chipcadence/browser/index.js"
       }
     }
   </script>
   ```

4. Import `prepareGameAudio` from `"./audio.js"` in the client. Preload once, enable a sound button when ready, and call `player.play()` directly in its click handler. Keep audio optional if loading fails. Reuse the player for the lifetime of the game. Wire the following calls to the matching game events, as in [index.html](index.html).

   | Event | Call |
   | --- | --- |
   | User enables music | `await player.play()` |
   | Quiet part of the harbour | `player.setLayerGain("base", 0, 0.6)` |
   | Return to the harbour mix | `player.setLayerGain("base", 1, 0.6)` |
   | Door interaction | `await openDoor()` |
   | Confirmed entry into a different room | `await enterRoom("cave")` or `await enterRoom("harbour")` |
   | Session ends | `await player.dispose()` |

5. From the client directory run `npm.cmd ci --ignore-scripts`, `npm.cmd run typecheck` and `npm.cmd run build` before building the server. Check that the browser loads `js/lib/chipcadence/browser/worklet.js` **and its relative imports** from the same origin. Keep the entire JS tree when deploying.

## Choosing a transition

For connected spaces with the same theme, write one song and assign parts to different layers. Fading a layer to zero keeps its instruments and musical clock running. Bringing it back preserves the current beat. Use the layer names from the active song.

For an unrelated score, `crossfade` starts the target at frame zero immediately. The promise resolves on acceptance. Wait for `state.crossfading` to clear before requesting another transition. In a game with rapid room changes, keep the latest desired room while a transition is pending. Beat-quantized starts, authored transition markers and automatic returns from interludes are outside this version.
