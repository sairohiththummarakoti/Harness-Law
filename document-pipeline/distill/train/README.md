# Harness model training (Colab)

`bakeoff.ipynb` trains Qwen3 1.7B, Qwen3 0.6B and SmolLM2 1.7B with LoRA on the same Ergo-labelled pairs,
scores each against Ergo's records (test papers + Keshav's 10), and picks by the decision rule
(smallest model within 2 points of the best field accuracy). The same notebook then runs the full
training for the winner and merges the adapter into one model for Bedrock Custom Model Import.

1. After labelling: `python distill/make_pairs.py split --task article --out distill/out/train-ergo`
2. Upload to Google Drive `HarnessModel/data/`: `train.jsonl`, `valid.jsonl`, `test.jsonl`
   (from `distill/out/train-ergo/data/`) and `keshav.jsonl` (= `distill/out/article-ergo/pairs.jsonl`).
3. Open `bakeoff.ipynb` in Colab, Runtime → T4 GPU, Run all.

Results, predictions and adapters are saved in Drive `HarnessModel/bakeoff/`. Public papers only, never client data.
`helpers.py` holds the formatting and scoring code (also written into the notebook); tests: smoke-run on a tiny model.
