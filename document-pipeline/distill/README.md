# distill: training data for the Harness model

Papers -> our pipeline (chunks) -> teacher (Amazon Ergo) -> checked JSON -> training pairs.

## 1. Collect papers
```bash
export OPENALEX_API_KEY=...                                   # free: openalex.org/settings/api
python distill/find_researchers.py --out ~/harness-papers/candidates.csv      # review / edit the list
python distill/collect_papers.py --candidates ~/harness-papers/candidates.csv \
    --out ~/harness-papers/training --types article,conference-paper,book-chapter,preprint \
    --max-downloads 40 --check-name                            # writes training/manifest.csv
```
Keshav Kaushik is excluded: his papers (keshav-papers) are the test set with an answer key.

## 2. Run them through the pipeline
```bash
python distill/bulk_upload.py --manifest ~/harness-papers/training/manifest.csv --dry-run
python distill/bulk_upload.py --manifest ~/harness-papers/training/manifest.csv
python eval/check_case.py training-                            # per-researcher progress
```
Uploads go under one separate training user (not a portal user), tagged harness-training=true.

## 3. Label with the teacher
```bash
python distill/make_pairs.py label --task article --manifest ~/harness-papers/training/manifest.csv \
    --teacher us.amazon.ergo-1.0 --max-tokens 16000 --out distill/out/train-ergo
python distill/make_pairs.py review --task article --out distill/out/train-ergo   # 10% human check
python distill/make_pairs.py split  --task article --out distill/out/train-ergo   # train/valid/test
```
Checks: title, DOI, ORCID, author position, key quotes must be in the paper's own text; DOI and
year are cross-checked with OpenAlex; anything not on the page must be null.
`show --match <name>` prints the exact teacher input; `--retry-rejected` relabels after a fix;
`compare_key.py` scores records against the answer key from Keshav's petition section.
