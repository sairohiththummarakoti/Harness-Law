"""Send Keshav's papers to the imported Harness model and score it against Ergo's records.

Usage:
  python test_bedrock.py --model-arn arn:aws:bedrock:...:imported-model/xxxx --region us-east-2 \
      --pairs ../out/article-ergo/pairs.jsonl [--n 3]
The prompt is built exactly like training: Qwen3 chat format, thinking switched off.
"""
import argparse
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "..", "train")]   # helpers.py: next to this file or in distill/train
import helpers as h  # noqa: E402  (same parse_json / score as the notebook)


def qwen3_prompt(messages):
    """Qwen3 chat template for system + user with enable_thinking=False (empty think block)."""
    out = "".join(f"<|im_start|>{m['role']}\n{m['content']}<|im_end|>\n" for m in messages[:-1])
    return out + "<|im_start|>assistant\n<think>\n\n</think>\n\n"


def invoke(client, arn, prompt, max_tokens):
    body = json.dumps({"prompt": prompt, "max_tokens": max_tokens, "temperature": 0})
    for attempt in range(8):
        try:
            r = client.invoke_model(modelId=arn, body=body, accept="application/json", contentType="application/json")
            return json.loads(r["body"].read())
        except client.exceptions.ModelNotReadyException:
            print("  model is waking up (cold start), waiting 30 s ..."); time.sleep(30)
    raise SystemExit("model still not ready after 4 minutes")


def text_of(resp):
    if "generation" in resp:
        return resp["generation"]
    if "choices" in resp:
        c = resp["choices"][0]
        return c.get("text") or c.get("message", {}).get("content", "")
    if "outputs" in resp:
        return resp["outputs"][0].get("text", "")
    return json.dumps(resp)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model-arn", required=True)
    ap.add_argument("--region", default="us-east-2")
    ap.add_argument("--pairs", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "out", "article-ergo", "pairs.jsonl"))
    ap.add_argument("--n", type=int, default=3)
    ap.add_argument("--max-tokens", type=int, default=1500)
    a = ap.parse_args()
    import boto3
    from botocore.config import Config
    client = boto3.client("bedrock-runtime", region_name=a.region, config=Config(read_timeout=300, retries={"max_attempts": 3}))
    convs = h.load_jsonl(a.pairs)[: a.n]
    rows = []
    for i, m in enumerate(convs, 1):
        t0 = time.time()
        resp = invoke(client, a.model_arn, qwen3_prompt(m), a.max_tokens)
        out = text_of(resp)
        pred = h.parse_json(out)
        s = h.score(pred, json.loads(m[-1]["content"]), m[1]["content"])
        rows.append(s)
        wrong = [k for k, v in s.items() if v is False]
        print(f"[{i}/{len(convs)}] {time.time() - t0:.1f}s  title: {(pred or {}).get('title', '-')[:70]!r}  wrong: {wrong or 'none'}")
        if i == 1:
            print("  raw response keys:", list(resp), "| first 300 chars:", out[:300].replace("\n", " "))
    print(json.dumps(h.summarize(rows), indent=1))


if __name__ == "__main__":
    main()
