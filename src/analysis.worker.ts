/// <reference lib="webworker" />
/** Runs audio analysis off the main thread so the UI stays responsive. */
import { analyzeAudio } from '../shared/analysis';

interface Job {
  id: number;
  samples: Float32Array;
  sampleRate: number;
}

const ctx = self as unknown as DedicatedWorkerGlobalScope;
ctx.onmessage = (e: MessageEvent<Job>) => {
  const { id, samples, sampleRate } = e.data;
  try {
    ctx.postMessage({ id, result: analyzeAudio(samples, sampleRate) });
  } catch (err) {
    ctx.postMessage({ id, error: (err as Error).message });
  }
};
