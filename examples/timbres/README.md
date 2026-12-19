# Lanterns Below the Causeway

An original eight-bar cue at 110 BPM. The lead makes a small climb on the first phrase and slides into a cycling arpeggio on the answer. A filtered bass and three-note pads carry the harmony. The kick, snare and hi-hat share the `drums` layer, while the lead and pad send to the stereo delay.

The six files under [instruments](instruments) are standalone v1 instrument presets. Copy the files into a new song's directory and refer to them by relative path.

From the repository root in PowerShell, build and render the cue.

```powershell
npm run build
node cli/chipcadence.mjs validate examples/timbres/song.yaml
node cli/chipcadence.mjs render examples/timbres/song.yaml -o causeway.wav
Invoke-Item causeway.wav
```

Listen for a distinct low kick, a short midrange snare and a brighter hi-hat. Check that the pad comes in slowly, the modulated lead remains clear during the chord changes and the delay decays after the final phrase.
