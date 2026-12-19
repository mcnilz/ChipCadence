# Standalone browser integration

From the repository root, run `npm run build` and `npm run serve`, then open `http://127.0.0.1:4173/examples/integration/index.html`. The page imports the compiled core and browser entries and uses the public `loadSong` and `createPlayer` APIs.

Start the music, crossfade, and play the click during the transition. Play the click again and stop the music while the effect is active. The status shows the audio timeline and active effect count. Audio initialization runs directly from the first Play, Crossfade or Play click button press.
