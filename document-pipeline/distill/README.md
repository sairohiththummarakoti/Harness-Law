# distill: training data for the Harness model

Our pipeline's chunks -> teacher (Amazon Ergo on Bedrock) -> checked JSON -> training pairs.

Two tasks:

| task | one teacher call covers | output | used for |
|---|---|---|---|
| `article` | one paper (first chunks + contribution / data statements) | article record: type, title, authors, beneficiary position, corresponding, ORCID, venue, volume/issue/number, dates, DOI, contribution roles, question, method, results, data statement, retracted, quotes | one article page of the authorship section (criterion vi) |
| `chunk` | one chunk | criterion + facts with exact quotes | sorting any evidence page by criterion |

```bash
# pilot: 10 papers from the portal folder "keshav-papers"
python distill/make_pairs.py label --task article --case keshav-papers \
    --beneficiary "Keshav Kaushik" --teacher <ergo-model-id> --limit 10
python distill/make_pairs.py review --task article   # fill in distill/out/article/review.csv
python distill/make_pairs.py split  --task article   # distill/out/article/data/{train,valid,test}.jsonl
```

- Checks: anything that could be invented (title, DOI, ORCID, beneficiary position, quotes,
  retraction) must be found in the paper's own text, or the answer is rejected.
- `label` is resumable; `rejected.jsonl` keeps every failed answer with its reason.
- `summary.json`: counts, types, tokens, estimated cost (`--price-in/--price-out`, Ergo price unconfirmed).
- Training files are in chat format, read directly by MLX-LM, TRL/Unsloth (Colab) and SageMaker.
