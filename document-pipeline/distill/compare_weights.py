"""Compare the base Qwen3-1.7B weights with the merged Harness model, tensor by tensor.

Reports, for the whole model and per layer type:
  - how many weights changed at all (exact comparison, in the saved dtype),
  - how big the change is (relative Frobenius norm of the delta),
  - for a sample of matrices, how much of the change lies in its top 16 directions (LoRA r=16 means about all),
  - optionally, the LoRA adapter's own trainable-parameter count.

Usage (from document-pipeline/):
  python distill/compare_weights.py --merged ~/path/to/harness-model-v2
  python distill/compare_weights.py --merged ~/path/to/harness-model-v2 --adapter ~/path/to/checkpoint-XXXX --csv out.csv

Only public model weights are read; no client data is involved.
"""
import argparse, csv, glob, json, os, re
from collections import defaultdict

import torch
from safetensors import safe_open


def tensors(folder):
    """Map tensor name -> safetensors file for a model folder (single or sharded)."""
    out = {}
    for f in sorted(glob.glob(os.path.join(folder, "*.safetensors"))):
        with safe_open(f, "pt") as st:
            for k in st.keys():
                out[k] = f
    if not out:
        raise SystemExit(f"no .safetensors files in {folder}")
    return out


def load(path, name):
    with safe_open(path, "pt") as st:
        return st.get_tensor(name)


def kind(name):
    m = re.search(r"\.(q_proj|k_proj|v_proj|o_proj|gate_proj|up_proj|down_proj)\.", name)
    if m:
        return m.group(1)
    if "embed_tokens" in name or "lm_head" in name:
        return "embeddings"
    if "norm" in name:
        return "norms"
    return "other"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--merged", required=True, help="folder with the merged model (the one imported to Bedrock)")
    ap.add_argument("--base", default="Qwen/Qwen3-1.7B", help="base model folder or Hugging Face id")
    ap.add_argument("--adapter", help="optional folder with adapter_model.safetensors (a Kaggle checkpoint)")
    ap.add_argument("--rank-samples", type=int, default=7, help="matrices to check the rank of the change (0 = skip)")
    ap.add_argument("--lora-r", type=int, default=16, help="LoRA rank used in training")
    ap.add_argument("--csv", help="optional per-tensor CSV output")
    a = ap.parse_args()

    base_dir = a.base
    if not os.path.isdir(base_dir):
        from huggingface_hub import snapshot_download
        base_dir = snapshot_download(a.base, allow_patterns=["*.safetensors", "*.json"])
    base, merged = tensors(base_dir), tensors(os.path.expanduser(a.merged))

    only_base = sorted(set(base) - set(merged))
    only_merged = sorted(set(merged) - set(base))
    if only_base or only_merged:
        print(f"note: {len(only_base)} tensors only in base, {len(only_merged)} only in merged "
              f"(e.g. {(only_base + only_merged)[:3]}); tied lm_head is normal")

    agg = defaultdict(lambda: {"n": 0, "changed": 0, "d2": 0.0, "b2": 0.0})
    rows, rank_checked = [], 0
    names = sorted(set(base) & set(merged))
    for i, name in enumerate(names):
        b, m = load(base[name], name), load(merged[name], name)
        if b.shape != m.shape:
            print(f"shape differs: {name} {tuple(b.shape)} vs {tuple(m.shape)}")
            continue
        changed = int((b != m).sum())
        d = m.float() - b.float()
        d2, b2 = float((d * d).sum()), float((b.float() ** 2).sum())
        k = kind(name)
        for key in (k, "TOTAL"):
            g = agg[key]
            g["n"] += b.numel(); g["changed"] += changed; g["d2"] += d2; g["b2"] += b2
        rank = ""
        if a.rank_samples and rank_checked < a.rank_samples and k.endswith("proj") and ".layers.0." in name:
            s2 = torch.linalg.svdvals(d) ** 2                          # bf16 rounding adds full-rank noise, so
            rank = f"{float(s2[:a.lora_r].sum() / s2.sum()):.1%}" if s2.sum() > 0 else "no change"  # report energy in top r
            rank_checked += 1
        rows.append([name, k, b.numel(), changed, f"{changed / b.numel():.4f}",
                     f"{(d2 / b2) ** 0.5 if b2 else 0:.6f}", rank])
        if (i + 1) % 50 == 0:
            print(f"  {i + 1}/{len(names)} tensors compared")

    print(f"\n{'part':<12}{'weights':>16}{'changed':>16}{'% changed':>11}{'rel. change':>13}")
    for key in ["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj", "embeddings", "norms", "other", "TOTAL"]:
        if key in agg:
            g = agg[key]
            rel = (g["d2"] / g["b2"]) ** 0.5 if g["b2"] else 0
            print(f"{key:<12}{g['n']:>16,}{g['changed']:>16,}{g['changed'] / g['n']:>11.2%}{rel:>13.4%}")

    print(f"\nshare of each change that lies in its top {a.lora_r} directions, layer 0 "
          f"(a LoRA change is rank {a.lora_r}, so this should be close to 100%; the rest is bf16 rounding):")
    for r in rows:
        if r[6] != "":
            print(f"  {r[0]:<55} {r[6]}")

    if a.adapter:
        f = glob.glob(os.path.join(os.path.expanduser(a.adapter), "adapter_model.safetensors"))
        if f:
            n = 0
            with safe_open(f[0], "pt") as st:
                for k in st.keys():
                    n += st.get_tensor(k).numel()
            cfg = os.path.join(os.path.expanduser(a.adapter), "adapter_config.json")
            r = json.load(open(cfg)).get("r") if os.path.exists(cfg) else "?"
            tot = agg["TOTAL"]["n"]
            print(f"\nLoRA adapter: {n:,} trainable parameters (r={r}) = {n / tot:.3%} of {tot:,}")
        else:
            print(f"\nno adapter_model.safetensors in {a.adapter}")

    if a.csv:
        with open(a.csv, "w", newline="") as fh:
            w = csv.writer(fh)
            w.writerow(["tensor", "part", "weights", "changed", "fraction_changed", "relative_change", "top_r_energy"])
            w.writerows(rows)
        print(f"\nper-tensor table: {a.csv}")


if __name__ == "__main__":
    main()
