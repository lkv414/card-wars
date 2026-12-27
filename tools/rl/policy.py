from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Dict, List, Sequence, Tuple

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

POLICY_SPEC_VERSION = 1
NUM_SLOTS = 29
SLOT_DYN_DIM = 12
GLOBAL_DIM = 104
CAND_DIM = 32


@dataclass
class PolicyConfig:
    vocab_size: int
    card_raw_dim: int
    card_dim: int = 24
    slot_dim: int = 24
    hidden: int = 192
    cand_hidden: int = 48
    val_hidden: int = 64
    num_slots: int = NUM_SLOTS
    slot_dyn_dim: int = SLOT_DYN_DIM
    global_dim: int = GLOBAL_DIM
    cand_dim: int = CAND_DIM


def _ortho_init(layer: nn.Linear, gain: float = math.sqrt(2.0)) -> None:
    nn.init.orthogonal_(layer.weight, gain=gain)
    if layer.bias is not None:
        nn.init.zeros_(layer.bias)


class CardWarsPolicy(nn.Module):
    """Compact Policy+Value network matching apps/server/src/bot-policy.ts 1-to-1."""

    def __init__(self, cfg: PolicyConfig, card_raw: np.ndarray | torch.Tensor) -> None:
        super().__init__()
        self.cfg = cfg
        raw_t = torch.as_tensor(card_raw, dtype=torch.float32)
        assert raw_t.shape == (cfg.vocab_size, cfg.card_raw_dim), (
            f"card_raw shape mismatch: {raw_t.shape} vs ({cfg.vocab_size}, {cfg.card_raw_dim})"
        )
        self.register_buffer("card_raw", raw_t)
        mask = torch.ones((cfg.vocab_size, 1), dtype=torch.float32)
        mask[0, 0] = 0.0
        self.register_buffer("unk_mask", mask)

        # Card encoder (folded into a single [vocab_size, card_dim] int8 table at export).
        self.card_id_emb = nn.Embedding(cfg.vocab_size, cfg.card_dim, padding_idx=0)
        nn.init.normal_(self.card_id_emb.weight, mean=0.0, std=0.02)
        with torch.no_grad():
            self.card_id_emb.weight[0].zero_()
        self.card_feat_proj = nn.Linear(cfg.card_raw_dim, cfg.card_dim)
        _ortho_init(self.card_feat_proj, gain=1.0)

        # Slot encoder (29 fixed slots).
        self.slot_enc = nn.Linear(cfg.card_dim + cfg.slot_dyn_dim, cfg.slot_dim)
        _ortho_init(self.slot_enc)

        # Residual trunk with LayerNorm.
        state_in_dim = cfg.num_slots * cfg.slot_dim + 3 * cfg.card_dim + cfg.global_dim
        self.trunk_fc1 = nn.Linear(state_in_dim, cfg.hidden)
        self.ln1 = nn.LayerNorm(cfg.hidden, eps=1e-5)
        self.trunk_fc2 = nn.Linear(cfg.hidden, cfg.hidden)
        self.ln2 = nn.LayerNorm(cfg.hidden, eps=1e-5)
        _ortho_init(self.trunk_fc1)
        _ortho_init(self.trunk_fc2)

        # Value head.
        self.val_fc1 = nn.Linear(cfg.hidden, cfg.val_hidden)
        self.val_fc2 = nn.Linear(cfg.val_hidden, 1)
        _ortho_init(self.val_fc1)
        _ortho_init(self.val_fc2, gain=0.01)

        # Factorized candidate scorer.
        act_in_dim = 2 * cfg.card_dim + 2 * cfg.slot_dim + cfg.cand_dim
        self.cand_fc1_state = nn.Linear(cfg.hidden, cfg.cand_hidden)
        self.cand_fc1_act = nn.Linear(act_in_dim, cfg.cand_hidden, bias=False)
        self.cand_fc2 = nn.Linear(cfg.cand_hidden, 1)
        _ortho_init(self.cand_fc1_state)
        _ortho_init(self.cand_fc1_act)
        _ortho_init(self.cand_fc2, gain=0.01)

    def get_card_table(self) -> torch.Tensor:
        feat_emb = F.silu(self.card_feat_proj(self.card_raw))
        table = (self.card_id_emb.weight + feat_emb) * self.unk_mask
        return table

    def _pool_sum(
        self,
        card_table: torch.Tensor,
        pool_ids: Sequence[Sequence[int]],
        device: torch.device,
    ) -> torch.Tensor:
        bsz = len(pool_ids)
        out = torch.zeros((bsz, self.cfg.card_dim), dtype=card_table.dtype, device=device)
        flat_ids: List[int] = []
        flat_b: List[int] = []
        for b, ids in enumerate(pool_ids):
            for cid in ids:
                if 0 < cid < self.cfg.vocab_size:
                    flat_ids.append(cid)
                    flat_b.append(b)
        if flat_ids:
            idx_t = torch.tensor(flat_ids, dtype=torch.long, device=device)
            b_t = torch.tensor(flat_b, dtype=torch.long, device=device)
            embs = card_table[idx_t]
            out.index_add_(0, b_t, embs)
            out = out * 0.1
        return out

    def encode_states(
        self,
        slot_card_ids: torch.Tensor,
        slot_dyn: torch.Tensor,
        global_feats: torch.Tensor,
        pool_my_discard: Sequence[Sequence[int]],
        pool_opp_discard: Sequence[Sequence[int]],
        pool_cast_spells: Sequence[Sequence[int]],
        card_table: torch.Tensor | None = None,
    ) -> Tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
        """Returns (h2 [B, hidden], value [B], slot_vecs [B, 29, slot_dim], card_table)."""
        device = slot_card_ids.device
        if card_table is None:
            card_table = self.get_card_table()
        bsz = slot_card_ids.shape[0]

        safe_ids = slot_card_ids.clamp(0, self.cfg.vocab_size - 1)
        slot_embs = card_table[safe_ids]  # [B, 29, card_dim]
        slot_in = torch.cat([slot_embs, slot_dyn], dim=-1)  # [B, 29, card_dim+12]
        slot_vecs = F.silu(self.slot_enc(slot_in))  # [B, 29, slot_dim]

        p_my = self._pool_sum(card_table, pool_my_discard, device)
        p_opp = self._pool_sum(card_table, pool_opp_discard, device)
        p_cast = self._pool_sum(card_table, pool_cast_spells, device)

        state_in = torch.cat(
            [slot_vecs.reshape(bsz, -1), p_my, p_opp, p_cast, global_feats], dim=-1
        )
        h1 = F.silu(self.ln1(self.trunk_fc1(state_in)))
        h2 = h1 + F.silu(self.ln2(self.trunk_fc2(h1)))
        val = torch.tanh(self.val_fc2(F.silu(self.val_fc1(h2)))).squeeze(-1)
        return h2, val, slot_vecs, card_table

    def score_candidates_flat(
        self,
        h2: torch.Tensor,
        slot_vecs: torch.Tensor,
        card_table: torch.Tensor,
        cand_batch_idx: torch.Tensor,
        cand_card_ids: torch.Tensor,
        cand_target_card_ids: torch.Tensor,
        cand_slot_ids: torch.Tensor,
        cand_target_slot_ids: torch.Tensor,
        cand_feats: torch.Tensor,
    ) -> torch.Tensor:
        """Scores a ragged batch of candidates concatenated into [total_cands, ...]."""
        if cand_batch_idx.numel() == 0:
            return torch.empty((0,), dtype=h2.dtype, device=h2.device)
        device = h2.device
        total_c = cand_batch_idx.shape[0]

        safe_c = cand_card_ids.clamp(0, self.cfg.vocab_size - 1)
        safe_tc = cand_target_card_ids.clamp(0, self.cfg.vocab_size - 1)
        c_emb = card_table[safe_c]
        tc_emb = card_table[safe_tc]

        s_valid = (cand_slot_ids >= 0) & (cand_slot_ids < self.cfg.num_slots)
        s_clamped = cand_slot_ids.clamp(0, self.cfg.num_slots - 1)
        s_vec = slot_vecs[cand_batch_idx, s_clamped] * s_valid.unsqueeze(-1).to(h2.dtype)

        ts_valid = (cand_target_slot_ids >= 0) & (cand_target_slot_ids < self.cfg.num_slots)
        ts_clamped = cand_target_slot_ids.clamp(0, self.cfg.num_slots - 1)
        ts_vec = slot_vecs[cand_batch_idx, ts_clamped] * ts_valid.unsqueeze(-1).to(h2.dtype)

        act_in = torch.cat([c_emb, tc_emb, s_vec, ts_vec, cand_feats], dim=-1)
        state_bias = self.cand_fc1_state(h2)[cand_batch_idx]
        ch = F.silu(self.cand_fc1_act(act_in) + state_bias)
        logits = self.cand_fc2(ch).squeeze(-1)
        assert logits.shape == (total_c,)
        return logits


def scatter_logits(
    flat_logits: torch.Tensor,
    cand_batch_idx: torch.Tensor,
    cand_local_idx: torch.Tensor,
    batch_size: int,
    max_k: int,
) -> Tuple[torch.Tensor, torch.Tensor]:
    """Scatter flat ragged logits into [batch_size, max_k] with a boolean valid mask."""
    device = flat_logits.device
    valid_mask = torch.zeros((batch_size, max_k), dtype=torch.bool, device=device)
    padded = torch.full((batch_size, max_k), -1e9, dtype=flat_logits.dtype, device=device)
    if flat_logits.numel() > 0:
        valid_mask[cand_batch_idx, cand_local_idx] = True
        padded[cand_batch_idx, cand_local_idx] = flat_logits
    return padded, valid_mask


def collate_batch(
    items: Sequence[Dict],
    device: torch.device,
) -> Dict:
    bsz = len(items)
    slot_card_ids = np.stack([np.asarray(it["obs"]["slotCardIds"], dtype=np.int64) for it in items], axis=0)
    slot_dyn = np.stack(
        [np.asarray(it["obs"]["slotDyn"], dtype=np.float32).reshape(NUM_SLOTS, SLOT_DYN_DIM) for it in items],
        axis=0,
    )
    global_feats = np.stack([np.asarray(it["obs"]["globalFeats"], dtype=np.float32) for it in items], axis=0)
    pool_my = [it["obs"]["poolMyDiscard"] for it in items]
    pool_opp = [it["obs"]["poolOppDiscard"] for it in items]
    pool_cast = [it["obs"]["poolCastSpells"] for it in items]

    counts: List[int] = []
    b_idx: List[np.ndarray] = []
    l_idx: List[np.ndarray] = []
    c_ids: List[np.ndarray] = []
    tc_ids: List[np.ndarray] = []
    s_ids: List[np.ndarray] = []
    ts_ids: List[np.ndarray] = []
    c_feats: List[np.ndarray] = []
    offsets: List[int] = [0]

    for i, it in enumerate(items):
        k = int(it["cands"]["count"])
        counts.append(k)
        offsets.append(offsets[-1] + k)
        if k > 0:
            b_idx.append(np.full((k,), i, dtype=np.int64))
            l_idx.append(np.arange(k, dtype=np.int64))
            c_ids.append(np.asarray(it["cands"]["candCardIds"], dtype=np.int64))
            tc_ids.append(np.asarray(it["cands"]["candTargetCardIds"], dtype=np.int64))
            s_ids.append(np.asarray(it["cands"]["candSlotIds"], dtype=np.int64))
            ts_ids.append(np.asarray(it["cands"]["candTargetSlotIds"], dtype=np.int64))
            c_feats.append(np.asarray(it["cands"]["candFeats"], dtype=np.float32).reshape(k, CAND_DIM))

    return {
        "batch_size": bsz,
        "max_k": max(counts, default=1),
        "counts": counts,
        "offsets": offsets,
        "slot_card_ids": torch.from_numpy(slot_card_ids).to(device),
        "slot_dyn": torch.from_numpy(slot_dyn).to(device),
        "global_feats": torch.from_numpy(global_feats).to(device),
        "pool_my": pool_my,
        "pool_opp": pool_opp,
        "pool_cast": pool_cast,
        "cand_batch_idx": torch.from_numpy(np.concatenate(b_idx) if b_idx else np.empty((0,), dtype=np.int64)).to(device),
        "cand_local_idx": torch.from_numpy(np.concatenate(l_idx) if l_idx else np.empty((0,), dtype=np.int64)).to(device),
        "cand_card_ids": torch.from_numpy(np.concatenate(c_ids) if c_ids else np.empty((0,), dtype=np.int64)).to(device),
        "cand_target_card_ids": torch.from_numpy(np.concatenate(tc_ids) if tc_ids else np.empty((0,), dtype=np.int64)).to(device),
        "cand_slot_ids": torch.from_numpy(np.concatenate(s_ids) if s_ids else np.empty((0,), dtype=np.int64)).to(device),
        "cand_target_slot_ids": torch.from_numpy(np.concatenate(ts_ids) if ts_ids else np.empty((0,), dtype=np.int64)).to(device),
        "cand_feats": torch.from_numpy(np.concatenate(c_feats) if c_feats else np.empty((0, CAND_DIM), dtype=np.float32)).to(device),
    }
