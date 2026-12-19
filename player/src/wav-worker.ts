import { encodeWav16, renderSong } from "../../dist/index.js";
import type { ResolvedSong } from "../../dist/index.js";

export type ExportResult =
  | { readonly ok: true; readonly wav: ArrayBuffer; readonly clippedSamples: number }
  | { readonly ok: false; readonly message: string };

const worker = globalThis as unknown as {
  onmessage: ((event: MessageEvent<ResolvedSong>) => void) | null;
  postMessage(result: ExportResult, transfer?: Transferable[]): void;
};

worker.onmessage = ({ data: song }) => {
  try {
    const { left, right, sampleRate, clippedSamples } = renderSong(song);
    const wav = encodeWav16(sampleRate, left, right).buffer;
    if (!(wav instanceof ArrayBuffer)) throw new Error("Could not transfer the exported WAV.");
    worker.postMessage({ ok: true, wav, clippedSamples }, [wav]);
  } catch (error) {
    worker.postMessage({ ok: false, message: error instanceof Error ? error.message : String(error) });
  }
};
