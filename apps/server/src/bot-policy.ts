import type { Command, PlayerView } from '@card-wars/protocol';
import rawPolicyWeights from './bot-policy-weights.json' with { type: 'json' };
import type { BotDeps } from './bot';
import {
  CAND_DIM,
  DEFAULT_CARD_VOCAB,
  GLOBAL_DIM,
  NUM_SLOTS,
  POLICY_SPEC_VERSION,
  SLOT_DYN_DIM,
  encodeCandidates,
  encodeObservation,
  type CardVocab,
  type EncodedCandidates,
  type EncodedObservation,
} from './bot-policy-spec';

// Compact pure-TypeScript int8 quantized inference engine for CardWarsPolicy.
// Compatible with Cloudflare Workers (no node:buffer, no WASM, < 1 ms per eval).
// Must match tools/rl/policy.py mathematically layer-for-layer.

export interface QuantizedMatrixJSON {
  shape: [number, number];
  /** Base64-encoded Float32Array of length `rows`. */
  scales: string;
  /** Base64-encoded Int8Array of length `rows * cols`. */
  data: string;
}

export interface PolicyDimsJSON {
  cardDim: number;
  slotDim: number;
  hidden: number;
  candHidden: number;
  valHidden: number;
  numSlots: number;
  slotDynDim: number;
  globalDim: number;
  candDim: number;
}

export interface QuantizedPolicyModelJSON {
  version: 1;
  specVersion: number;
  vocabHash: string;
  vocabSize: number;
  dims: PolicyDimsJSON;
  cardTable: QuantizedMatrixJSON;
  slotW: QuantizedMatrixJSON;
  slotB: string;
  trunk1W: QuantizedMatrixJSON;
  trunk1B: string;
  ln1W: string;
  ln1B: string;
  trunk2W: QuantizedMatrixJSON;
  trunk2B: string;
  ln2W: string;
  ln2B: string;
  val1W: QuantizedMatrixJSON;
  val1B: string;
  val2W: QuantizedMatrixJSON;
  val2B: string;
  candStateW: QuantizedMatrixJSON;
  candB1: string;
  candActW: QuantizedMatrixJSON;
  cand2W: QuantizedMatrixJSON;
  candB2: string;
}

interface DequantMatrix {
  rows: number;
  cols: number;
  weights: Float32Array;
}

export interface LoadedPolicyModel {
  vocabHash: string;
  vocabSize: number;
  dims: PolicyDimsJSON;
  /** Flattened [vocabSize * cardDim] float32 lookup table (dequantized once at load). */
  cardTable: Float32Array;
  slotW: DequantMatrix;
  slotB: Float32Array;
  trunk1W: DequantMatrix;
  trunk1B: Float32Array;
  ln1W: Float32Array;
  ln1B: Float32Array;
  trunk2W: DequantMatrix;
  trunk2B: Float32Array;
  ln2W: Float32Array;
  ln2B: Float32Array;
  val1W: DequantMatrix;
  val1B: Float32Array;
  val2W: DequantMatrix;
  val2B: Float32Array;
  candStateW: DequantMatrix;
  candB1: Float32Array;
  candActW: DequantMatrix;
  cand2W: DequantMatrix;
  candB2: Float32Array;
  // Reusable scratch buffers to keep GC pressure zero on Workers.
  slotInBuf: Float32Array;
  slotVecsBuf: Float32Array;
  stateInBuf: Float32Array;
  h1Buf: Float32Array;
  h2Buf: Float32Array;
  valHBuf: Float32Array;
  candStateBuf: Float32Array;
  actInBuf: Float32Array;
  candHBuf: Float32Array;
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function decodeFloat32(b64: string, expectedLen: number): Float32Array {
  const bytes = decodeBase64ToBytes(b64);
  if (bytes.byteLength !== expectedLen * 4) {
    throw new Error(`Float32 length mismatch: expected ${expectedLen * 4} bytes, got ${bytes.byteLength}`);
  }
  const view = new Float32Array(bytes.buffer, bytes.byteOffset, expectedLen);
  return new Float32Array(view);
}

function dequantizeMatrix(m: QuantizedMatrixJSON): DequantMatrix {
  const [rows, cols] = m.shape;
  const scales = decodeFloat32(m.scales, rows);
  const rawBytes = decodeBase64ToBytes(m.data);
  if (rawBytes.byteLength !== rows * cols) {
    throw new Error(`Int8 matrix length mismatch: expected ${rows * cols}, got ${rawBytes.byteLength}`);
  }
  const q = new Int8Array(rawBytes.buffer, rawBytes.byteOffset, rows * cols);
  const weights = new Float32Array(rows * cols);
  for (let r = 0; r < rows; r++) {
    const s = scales[r]!;
    const base = r * cols;
    for (let c = 0; c < cols; c++) {
      weights[base + c] = q[base + c]! * s;
    }
  }
  return { rows, cols, weights };
}

export function loadQuantizedPolicy(
  json: QuantizedPolicyModelJSON,
  vocab: CardVocab = DEFAULT_CARD_VOCAB,
): LoadedPolicyModel {
  if (json.version !== 1 || json.specVersion !== POLICY_SPEC_VERSION) {
    throw new Error(`Unsupported policy model version: ${json.version}/${json.specVersion}`);
  }
  if (json.vocabHash !== vocab.vocabHash || json.vocabSize !== vocab.vocabSize) {
    throw new Error(
      `Policy vocab mismatch: model=${json.vocabHash}(${json.vocabSize}) vs runtime=${vocab.vocabHash}(${vocab.vocabSize})`,
    );
  }
  const d = json.dims;
  if (
    d.numSlots !== NUM_SLOTS ||
    d.slotDynDim !== SLOT_DYN_DIM ||
    d.globalDim !== GLOBAL_DIM ||
    d.candDim !== CAND_DIM
  ) {
    throw new Error('Policy dims mismatch with bot-policy-spec constants');
  }

  const cardMat = dequantizeMatrix(json.cardTable);
  const stateInDim = d.numSlots * d.slotDim + 3 * d.cardDim + d.globalDim;
  const actInDim = 2 * d.cardDim + 2 * d.slotDim + d.candDim;

  return {
    vocabHash: json.vocabHash,
    vocabSize: json.vocabSize,
    dims: d,
    cardTable: cardMat.weights,
    slotW: dequantizeMatrix(json.slotW),
    slotB: decodeFloat32(json.slotB, d.slotDim),
    trunk1W: dequantizeMatrix(json.trunk1W),
    trunk1B: decodeFloat32(json.trunk1B, d.hidden),
    ln1W: decodeFloat32(json.ln1W, d.hidden),
    ln1B: decodeFloat32(json.ln1B, d.hidden),
    trunk2W: dequantizeMatrix(json.trunk2W),
    trunk2B: decodeFloat32(json.trunk2B, d.hidden),
    ln2W: decodeFloat32(json.ln2W, d.hidden),
    ln2B: decodeFloat32(json.ln2B, d.hidden),
    val1W: dequantizeMatrix(json.val1W),
    val1B: decodeFloat32(json.val1B, d.valHidden),
    val2W: dequantizeMatrix(json.val2W),
    val2B: decodeFloat32(json.val2B, 1),
    candStateW: dequantizeMatrix(json.candStateW),
    candB1: decodeFloat32(json.candB1, d.candHidden),
    candActW: dequantizeMatrix(json.candActW),
    cand2W: dequantizeMatrix(json.cand2W),
    candB2: decodeFloat32(json.candB2, 1),
    slotInBuf: new Float32Array(d.cardDim + d.slotDynDim),
    slotVecsBuf: new Float32Array(d.numSlots * d.slotDim),
    stateInBuf: new Float32Array(stateInDim),
    h1Buf: new Float32Array(d.hidden),
    h2Buf: new Float32Array(d.hidden),
    valHBuf: new Float32Array(d.valHidden),
    candStateBuf: new Float32Array(d.candHidden),
    actInBuf: new Float32Array(actInDim),
    candHBuf: new Float32Array(d.candHidden),
  };
}

function silu(x: number): number {
  return x / (1 + Math.exp(-x));
}

function matVec(mat: DequantMatrix, x: Float32Array, bias: Float32Array | null, out: Float32Array): void {
  const { rows, cols, weights } = mat;
  for (let r = 0; r < rows; r++) {
    let sum = bias ? bias[r]! : 0;
    const base = r * cols;
    for (let c = 0; c < cols; c++) {
      sum += weights[base + c]! * x[c]!;
    }
    out[r] = sum;
  }
}

function layerNormInPlace(x: Float32Array, w: Float32Array, b: Float32Array): void {
  const n = x.length;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += x[i]!;
  mean /= n;
  let varSum = 0;
  for (let i = 0; i < n; i++) {
    const d = x[i]! - mean;
    varSum += d * d;
  }
  const invStd = 1 / Math.sqrt(varSum / n + 1e-5);
  for (let i = 0; i < n; i++) {
    x[i] = (x[i]! - mean) * invStd * w[i]! + b[i]!;
  }
}

function addPoolEmb(
  out: Float32Array,
  outOffset: number,
  cardTable: Float32Array,
  cardDim: number,
  vocabSize: number,
  poolIds: readonly number[],
): void {
  for (let d = 0; d < cardDim; d++) out[outOffset + d] = 0;
  if (poolIds.length === 0) return;
  for (let i = 0; i < poolIds.length; i++) {
    const idx = poolIds[i]!;
    if (idx <= 0 || idx >= vocabSize) continue;
    const base = idx * cardDim;
    for (let d = 0; d < cardDim; d++) {
      out[outOffset + d]! += cardTable[base + d]!;
    }
  }
  const inv = 0.1; // Exact match with Python pool / 10.0 scaling.
  for (let d = 0; d < cardDim; d++) {
    out[outOffset + d]! *= inv;
  }
}

export interface PolicyEvaluation {
  logits: Float32Array;
  value: number;
}

export function evaluatePolicy(
  model: LoadedPolicyModel,
  obs: EncodedObservation,
  cands: EncodedCandidates,
): PolicyEvaluation {
  const { cardDim, slotDim, hidden, candHidden, valHidden, numSlots, slotDynDim, globalDim, candDim } = model.dims;
  const { cardTable, vocabSize, slotInBuf, slotVecsBuf, stateInBuf, h1Buf, h2Buf, valHBuf, candStateBuf, actInBuf, candHBuf } = model;

  // 1. Encode 29 fixed slots: silu(slotW @ [cardEmb, slotDyn] + slotB).
  for (let s = 0; s < numSlots; s++) {
    const cid = obs.slotCardIds[s]!;
    const safeCid = cid > 0 && cid < vocabSize ? cid : 0;
    const cBase = safeCid * cardDim;
    for (let d = 0; d < cardDim; d++) slotInBuf[d] = cardTable[cBase + d]!;
    const dynBase = s * slotDynDim;
    for (let d = 0; d < slotDynDim; d++) slotInBuf[cardDim + d] = obs.slotDyn[dynBase + d]!;

    const outBase = s * slotDim;
    for (let r = 0; r < slotDim; r++) {
      let sum = model.slotB[r]!;
      const wBase = r * model.slotW.cols;
      for (let c = 0; c < model.slotW.cols; c++) {
        sum += model.slotW.weights[wBase + c]! * slotInBuf[c]!;
      }
      const sv = silu(sum);
      slotVecsBuf[outBase + r] = sv;
      stateInBuf[outBase + r] = sv;
    }
  }

  // 2. Card pools (myDiscard, oppDiscard, castSpells) + global features.
  let off = numSlots * slotDim;
  addPoolEmb(stateInBuf, off, cardTable, cardDim, vocabSize, obs.poolMyDiscard);
  off += cardDim;
  addPoolEmb(stateInBuf, off, cardTable, cardDim, vocabSize, obs.poolOppDiscard);
  off += cardDim;
  addPoolEmb(stateInBuf, off, cardTable, cardDim, vocabSize, obs.poolCastSpells);
  off += cardDim;
  for (let i = 0; i < globalDim; i++) {
    stateInBuf[off + i] = obs.globalFeats[i]!;
  }

  // 3. Trunk: h1 = silu(LN1(W1 @ x + b1)), h2 = h1 + silu(LN2(W2 @ h1 + b2)).
  matVec(model.trunk1W, stateInBuf, model.trunk1B, h1Buf);
  layerNormInPlace(h1Buf, model.ln1W, model.ln1B);
  for (let i = 0; i < hidden; i++) h1Buf[i] = silu(h1Buf[i]!);

  matVec(model.trunk2W, h1Buf, model.trunk2B, h2Buf);
  layerNormInPlace(h2Buf, model.ln2W, model.ln2B);
  for (let i = 0; i < hidden; i++) h2Buf[i] = h1Buf[i]! + silu(h2Buf[i]!);

  // 4. Value head: tanh(val2W @ silu(val1W @ h2 + val1B) + val2B).
  matVec(model.val1W, h2Buf, model.val1B, valHBuf);
  for (let i = 0; i < valHidden; i++) valHBuf[i] = silu(valHBuf[i]!);
  let valSum = model.val2B[0]!;
  for (let c = 0; c < valHidden; c++) valSum += model.val2W.weights[c]! * valHBuf[c]!;
  const value = Math.tanh(valSum);

  // 5. Factorized candidate scorer.
  const kCount = cands.count;
  const logits = new Float32Array(kCount);
  if (kCount > 0) {
    matVec(model.candStateW, h2Buf, model.candB1, candStateBuf);
    const actCols = model.candActW.cols;
    for (let k = 0; k < kCount; k++) {
      let aOff = 0;
      const cid = cands.candCardIds[k]!;
      const cBase = (cid > 0 && cid < vocabSize ? cid : 0) * cardDim;
      for (let d = 0; d < cardDim; d++) actInBuf[aOff + d] = cardTable[cBase + d]!;
      aOff += cardDim;

      const tcid = cands.candTargetCardIds[k]!;
      const tcBase = (tcid > 0 && tcid < vocabSize ? tcid : 0) * cardDim;
      for (let d = 0; d < cardDim; d++) actInBuf[aOff + d] = cardTable[tcBase + d]!;
      aOff += cardDim;

      const sid = cands.candSlotIds[k]!;
      if (sid >= 0 && sid < numSlots) {
        const sBase = sid * slotDim;
        for (let d = 0; d < slotDim; d++) actInBuf[aOff + d] = slotVecsBuf[sBase + d]!;
      } else {
        for (let d = 0; d < slotDim; d++) actInBuf[aOff + d] = 0;
      }
      aOff += slotDim;

      const tsid = cands.candTargetSlotIds[k]!;
      if (tsid >= 0 && tsid < numSlots) {
        const tsBase = tsid * slotDim;
        for (let d = 0; d < slotDim; d++) actInBuf[aOff + d] = slotVecsBuf[tsBase + d]!;
      } else {
        for (let d = 0; d < slotDim; d++) actInBuf[aOff + d] = 0;
      }
      aOff += slotDim;

      const fBase = k * candDim;
      for (let d = 0; d < candDim; d++) actInBuf[aOff + d] = cands.candFeats[fBase + d]!;

      for (let r = 0; r < candHidden; r++) {
        let sum = candStateBuf[r]!;
        const wBase = r * actCols;
        for (let c = 0; c < actCols; c++) {
          sum += model.candActW.weights[wBase + c]! * actInBuf[c]!;
        }
        candHBuf[r] = silu(sum);
      }

      let logit = model.candB2[0]!;
      for (let c = 0; c < candHidden; c++) logit += model.cand2W.weights[c]! * candHBuf[c]!;
      logits[k] = logit;
    }
  }

  return { logits, value };
}

export function evaluatePolicyForView(
  model: LoadedPolicyModel,
  view: PlayerView,
  candidates: readonly Command[],
  deps: BotDeps,
  vocab: CardVocab = DEFAULT_CARD_VOCAB,
): PolicyEvaluation {
  const obs = encodeObservation(view, deps, vocab);
  const cands = encodeCandidates(view, candidates, deps, vocab);
  return evaluatePolicy(model, obs, cands);
}

let activePolicyModel: LoadedPolicyModel | null = null;
let policyModelLoaded = false;
let policyModelOverriddenForTests = false;

/** Returns the active trained int8 policy model (lazily loaded from bot-policy-weights.json). */
export function getActivePolicyModel(): LoadedPolicyModel | null {
  if (policyModelOverriddenForTests) return activePolicyModel;
  if (!policyModelLoaded) {
    policyModelLoaded = true;
    activePolicyModel = loadQuantizedPolicy(
      rawPolicyWeights as unknown as QuantizedPolicyModelJSON,
      DEFAULT_CARD_VOCAB,
    );
  }
  return activePolicyModel;
}

export function setActivePolicyModelForTests(model: LoadedPolicyModel | null): void {
  policyModelOverriddenForTests = true;
  activePolicyModel = model;
}

export function resetActivePolicyModelForTests(): void {
  policyModelOverriddenForTests = false;
}
