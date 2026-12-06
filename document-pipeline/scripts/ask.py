"""Ask the RAG index a question.

  export OPENSEARCH_ENDPOINT=https://<id>.aoss.us-east-2.on.aws
  python3 scripts/ask.py "What drugs are used to treat Chagas disease?"            # top chunks
  python3 scripts/ask.py "What drugs are used to treat Chagas disease?" --answer   # LLM answer + citations
  options: --k 8   --doc <doc_id>   --include-back-matter   --model <bedrock model id>

Needs: pip install boto3 "botocore[crt]" opensearch-py requests, and AWS credentials
allowed by the collection's data access policy.
"""
import argparse
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import rag_answer  # noqa: E402
import rag_store  # noqa: E402

p = argparse.ArgumentParser()
p.add_argument("question")
p.add_argument("--k", type=int, default=5)
p.add_argument("--doc", help="limit to one doc_id")
p.add_argument("--include-back-matter", action="store_true", help="also search references, abbreviations, ...")
p.add_argument("--answer", action="store_true", help="have the LLM write an answer with citations")
p.add_argument("--model", help="Bedrock model id for --answer (default: LLM_MODEL_ID)")
a = p.parse_args()


def show_source(i, hit, width=500):
    pages = ",".join(map(str, hit.get("pages") or [])) or "-"
    print(f"\n[{i}] score {hit['score']:.3f}  {rag_answer.paper_name(hit['source_pdf'])}  pages {pages}")
    if hit.get("headings"):
        print(f"    section: {' > '.join(hit['headings'])}")
    if width:
        print("    " + hit["text"][:width].replace("\n", " ") + (" ..." if len(hit["text"]) > width else ""))


if a.answer:
    result = rag_answer.answer(a.question, k=a.k, doc_id=a.doc,
                               include_back_matter=a.include_back_matter, model_id=a.model)
    print("\nANSWER\n" + "=" * 70 + "\n" + result["answer"] + "\n" + "=" * 70)
    print("\nSOURCES" + (" (cited: " + ", ".join(map(str, result["cited"])) + ")" if result["cited"] else ""))
    for i, hit in enumerate(result["sources"], 1):
        show_source(i, hit, width=0)
    if result["usage"]:
        print(f"\ntokens: in {result['usage'].get('inputTokens')}, out {result['usage'].get('outputTokens')}")
else:
    for i, hit in enumerate(rag_store.search(a.question, k=a.k, doc_id=a.doc,
                                             include_back_matter=a.include_back_matter), 1):
        show_source(i, hit)
