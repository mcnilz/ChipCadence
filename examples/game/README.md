# Adaptive room music

The [score](rooms.yaml) has a common pulse for the atrium, garden and vault. The initial room starts directly. A room change waits for the next of two exits, at most one second away during ordinary playback. A four-row bridge takes half a second and leads to a different entry in the melody. The two routes back to the atrium use different bridges. Try requesting another room before the exit, then during the bridge.

The discovery motif can interrupt the music or play over it on a beat. The door sound plays independently. The harbour and cave buttons demonstrate cross-song transitions scheduled on a bar. Choose Rooms of Light to return to the adaptive score.

Run `npm.cmd run release`, then `npm.cmd run serve` and open [the game example](http://127.0.0.1:4173/game/). The generated `artifacts/game/` can also be hosted on localhost or HTTPS. Audio begins only after the user clicks Start music.

## Integrate with Adventure Chat

Place the archive in `src/AdventureChat.Client/vendor/`. From the client directory, install the package and copy the adapter and asset script once.

```powershell
npm.cmd install --ignore-scripts .\vendor\chipcadence-0.2.0.tgz
Copy-Item .\node_modules\chipcadence\examples\game\audio.ts .\src\audio.ts
Copy-Item .\node_modules\chipcadence\examples\game\copy-audio.mjs .\scripts\copy-audio.mjs
```

Keep the archive with the manifest and lockfile. Extend the existing client build command to `tsc && node scripts/copy-libs.js && node scripts/copy-audio.mjs ../AdventureChat.Server/wwwroot`. This copies the JS module tree and MIT license, then bundles each score as a same-origin text file. The `.txt` extension works with plain-text static hosting. Edit the trusted source list to bundle your own music.

Add the import map from [index.html](index.html) to the server's `wwwroot/index.html` before the first module script. Import `prepareGameAudio` from `"./audio.js"` in the client. Preload once, enable a sound button when ready, then call `player.play()` directly from its click handler. Keep this player across room changes. Map confirmed game events to scene IDs on the client. No world schema changes are required.

| Game event | Call |
| --- | --- |
| Enter a room | `player.setScene("garden")` |
| Discover an item | `player.playCue("cue", "beat", "insert")` |
| Play a musical accent over the current phrase | `player.playCue("cue", "beat", "overlay")` |
| Approach the edge of a room | `player.setLayerGain("foundation", 0.3, 1)` |
| Open a door | `await openDoor()` |
| Switch to a different song on a bar | `await switchSong("cave")` |
| End the session | `await player.dispose()` |

Use `state.pendingScene`, `state.scene`, `state.bridge`, `state.pendingCue`, `state.cue`, `state.entry` and `state.row` to report progress. A room request is pending until its exit and bridge finish. `state.pendingCrossfade` and `state.crossfading` indicate a scheduled or active song change. Use `onMarker` for visual feedback. Keep audio optional if loading fails.
