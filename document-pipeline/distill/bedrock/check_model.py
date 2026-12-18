"""Check a merged model folder before Bedrock Custom Model Import (no torch needed).

Usage: python check_model.py ~/harness-work/harness-model
- reads the safetensors header: tensor count, dtype, key prefix
- compares config.json with the original Qwen3-1.7B shape
- lists the files Bedrock needs
"""
import json
import os
import struct
import sys

EXPECT = {"architectures": ["Qwen3ForCausalLM"], "hidden_size": 2048, "num_hidden_layers": 28,
          "num_attention_heads": 16, "num_key_value_heads": 8, "vocab_size": 151936}
NEEDED = ["config.json", "tokenizer.json", "tokenizer_config.json"]


def header(path):
    with open(path, "rb") as f:
        n = struct.unpack("<Q", f.read(8))[0]
        return json.loads(f.read(n))


def main(folder):
    folder = os.path.expanduser(folder)
    files = sorted(os.listdir(folder))
    print("files:", files)
    ok = True
    for f in NEEDED:
        if f not in files:
            print("  MISSING", f); ok = False
    shards = [f for f in files if f.endswith(".safetensors")]
    if not shards:
        print("  MISSING *.safetensors"); return 1
    tensors = {}
    for s in shards:
        h = header(os.path.join(folder, s)); h.pop("__metadata__", None); tensors.update(h)
    dtypes = sorted({t["dtype"] for t in tensors.values()})
    bad_keys = [k for k in tensors if k.startswith("base_model") or "lora" in k]
    size = sum(os.path.getsize(os.path.join(folder, s)) for s in shards) / 1e9
    print(f"weights: {len(tensors)} tensors, dtypes {dtypes}, {size:.2f} GB, e.g. {sorted(tensors)[0]}")
    if bad_keys:
        print("  LoRA/peft keys left in weights (merge did not finish):", bad_keys[:3]); ok = False
    if dtypes != ["BF16"]:
        print("  note: expected BF16 weights")
    cfg = json.load(open(os.path.join(folder, "config.json")))
    for k, v in EXPECT.items():
        if cfg.get(k) != v:
            print(f"  config {k} = {cfg.get(k)!r}, expected {v!r}"); ok = False
    print("config transformers_version:", cfg.get("transformers_version"), "| torch_dtype:", cfg.get("torch_dtype"),
          "| rope_theta:", cfg.get("rope_theta"))
    tc = json.load(open(os.path.join(folder, "tokenizer_config.json")))
    print("chat template in tokenizer_config.json:", "yes" if tc.get("chat_template") else "NO")
    print("READY FOR IMPORT" if ok else "NOT READY - see lines above")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1] if len(sys.argv) > 1 else "."))
