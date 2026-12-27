import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_CARD_VOCAB,
  GLOBAL_DIM,
  NUM_SLOTS,
  SLOT_DYN_DIM,
  CAND_DIM,
  type EncodedCandidates,
  type EncodedObservation,
  type SerializedCandidates,
  type SerializedObservation,
} from '../../apps/server/src/bot-policy-spec';
import {
  evaluatePolicy,
  loadQuantizedPolicy,
  type QuantizedPolicyModelJSON,
} from '../../apps/server/src/bot-policy';

interface ParitySample {
  obs: SerializedObservation;
  cands: SerializedCandidates;
  ptFloatLogits: number[];
  ptFloatValue: number;
  ptInt8Logits: number[];
  ptInt8Value: number;
}

function getArg(name: string): string {
  const idx = process.argv.indexOf(name);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1]!;
  throw new Error(`Missing required arg: ${name}`);
}

function hydrateObs(s: SerializedObservation): EncodedObservation {
  return {
    slotCardIds: Int32Array.from(s.slotCardIds),
    slotDyn: Float32Array.from(s.slotDyn),
    globalFeats: Float32Array.from(s.globalFeats),
    poolMyDiscard: s.poolMyDiscard,
    poolOppDiscard: s.poolOppDiscard,
    poolCastSpells: s.poolCastSpells,
  };
}

function hydrateCands(s: SerializedCandidates): EncodedCandidates {
  return {
    count: s.count,
    candCardIds: Int32Array.from(s.candCardIds),
    candTargetCardIds: Int32Array.from(s.candTargetCardIds),
    candSlotIds: Int32Array.from(s.candSlotIds),
    candTargetSlotIds: Int32Array.from(s.candTargetSlotIds),
    candFeats: Float32Array.from(s.candFeats),
  };
}

const modelPath = getArg('--model');
const parityPath = getArg('--parity');

const rawModelStr = fs.readFileSync(modelPath, 'utf8');
const rawBytes = Buffer.byteLength(rawModelStr, 'utf8');
const modelJson = JSON.parse(rawModelStr) as QuantizedPolicyModelJSON;
const model = loadQuantizedPolicy(modelJson, DEFAULT_CARD_VOCAB);

const samples = JSON.parse(fs.readFileSync(parityPath, 'utf8')) as ParitySample[];
let maxInt8Diff = 0;
let maxFloatDiff = 0;
let maxInt8ValDiff = 0;
let maxFloatValDiff = 0;

for (const sample of samples) {
  const obs = hydrateObs(sample.obs);
  const cands = hydrateCands(sample.cands);
  if (
    obs.slotCardIds.length !== NUM_SLOTS ||
    obs.slotDyn.length !== NUM_SLOTS * SLOT_DYN_DIM ||
    obs.globalFeats.length !== GLOBAL_DIM ||
    cands.candFeats.length !== cands.count * CAND_DIM
  ) {
    throw new Error('Parity sample shape mismatch');
  }
  const res = evaluatePolicy(model, obs, cands);
  maxInt8ValDiff = Math.max(maxInt8ValDiff, Math.abs(res.value - sample.ptInt8Value));
  maxFloatValDiff = Math.max(maxFloatValDiff, Math.abs(res.value - sample.ptFloatValue));
  for (let i = 0; i < cands.count; i++) {
    maxInt8Diff = Math.max(maxInt8Diff, Math.abs(res.logits[i]! - sample.ptInt8Logits[i]!));
    maxFloatDiff = Math.max(maxFloatDiff, Math.abs(res.logits[i]! - sample.ptFloatLogits[i]!));
  }
}

// Benchmark 100 forward passes on sample 0.
const benchObs = hydrateObs(samples[0]!.obs);
const benchCands = hydrateCands(samples[0]!.cands);
for (let i = 0; i < 10; i++) evaluatePolicy(model, benchObs, benchCands);
const t0 = performance.now();
for (let i = 0; i < 100; i++) evaluatePolicy(model, benchObs, benchCands);
const avgMs = (performance.now() - t0) / 100;

const zlib = await import('node:zlib');
const gzBytes = zlib.gzipSync(rawModelStr).byteLength;

console.log(`Model file: ${path.basename(modelPath)}`);
console.log(`Size: ${(rawBytes / 1024).toFixed(1)} KB raw, ${(gzBytes / 1024).toFixed(1)} KB gzipped`);
console.log(`Samples checked: ${samples.length}`);
console.log(`Max |TS - PyTorch_int8| logit=${maxInt8Diff.toExponential(3)} value=${maxInt8ValDiff.toExponential(3)}`);
console.log(`Max |TS - PyTorch_fp32| logit=${maxFloatDiff.toExponential(3)} value=${maxFloatValDiff.toExponential(3)}`);
console.log(`Avg V8 latency: ${avgMs.toFixed(3)} ms/eval`);

if (maxInt8Diff > 1e-4 || maxInt8ValDiff > 1e-4) {
  console.error('PARITY FAILURE: TS int8 diverged from PyTorch dequantized int8!');
  process.exit(1);
}
if (maxFloatDiff > 0.05 || maxFloatValDiff > 0.05) {
  console.error('QUANTIZATION WARNING: TS int8 vs PyTorch fp32 exceeded 0.05 tolerance!');
  process.exit(1);
}
console.log('PARITY OK');
