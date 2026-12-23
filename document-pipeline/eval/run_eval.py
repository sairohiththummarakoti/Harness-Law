"""Trace the RAG in Arize Phoenix and score it with RAGAS.

Runs each question in golden_set.jsonl through the SAME code rag-ask uses
(rag_store.search -> rag_answer.build_prompt -> rag_answer.call_llm with the evidence prompt),
from your laptop, with your AWS login. Nothing in AWS is changed.

  1. Tracing (Phoenix): one trace per question:
       rag_query (CHAIN)
         ├─ retrieve (RETRIEVER)  Titan embedding + OpenSearch top-k, with the chunks and scores
         └─ Bedrock Converse (LLM) Qwen3 prompt, answer, token counts   (auto-instrumented)
  2. Scoring (RAGAS), judge = Bedrock:
       retrieval:  context precision, context recall
       generation: faithfulness, answer relevancy, answer correctness
     plus our own: hit rate (right file retrieved) and refusal accuracy (unanswerable -> "not found").
     Scores are written to eval/reports/ and attached to each trace in Phoenix.

Usage (Phoenix running: `phoenix serve`, UI at http://localhost:6006):
  python eval/run_eval.py --user-id <64-hex user id>            # all questions
  python eval/run_eval.py --user-id <id> --limit 3 --no-ragas     # quick tracing check, cheapest
"""
import argparse
import csv
import warnings
import json
import os
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "src"))
os.environ.setdefault("AWS_REGION", "us-east-2")
os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-2")
os.environ.setdefault("OPENSEARCH_ENDPOINT", "https://qu0oqn3pe6mqgizgh4qh.aoss.us-east-2.on.aws")
os.environ.setdefault("EVIDENCE_INDEX", "evidence-chunks")
os.environ.setdefault("VECTOR_STORE", "s3vectors")       # live store; VECTOR_STORE=opensearch for the old one

import ask_api  # noqa: E402
import rag_answer  # noqa: E402
import rag_store  # noqa: E402
import settings  # noqa: E402

warnings.filterwarnings("ignore", category=DeprecationWarning)

NOT_FOUND_MARKERS = ("not found", "couldn't find", "could not find", "do not contain", "does not contain",
                     "do not cover", "does not cover", "do not state", "does not state", "not stated", "not mentioned", "no information", "not in the")


def load_questions(path, limit=None):
    rows = [json.loads(line) for line in Path(path).read_text().splitlines() if line.strip()]
    return rows[:limit] if limit else rows


def setup_tracing(endpoint, project):
    from openinference.instrumentation.bedrock import BedrockInstrumentor
    from phoenix.otel import register
    provider = register(project_name=project, endpoint=endpoint, batch=False, verbose=False)
    BedrockInstrumentor().instrument(tracer_provider=provider)
    return provider.get_tracer("harness-rag-eval")


def run_question(tracer, row, user_ids, k, case):
    """One traced RAG run, exactly like rag-ask. Returns contexts, answer, timings, root span id."""
    from openinference.semconv.trace import OpenInferenceSpanKindValues, SpanAttributes
    kind = SpanAttributes.OPENINFERENCE_SPAN_KIND
    with tracer.start_as_current_span("rag_query") as root:
        root.set_attribute(kind, OpenInferenceSpanKindValues.CHAIN.value)
        root.set_attribute(SpanAttributes.INPUT_VALUE, row["question"])
        root.set_attribute("eval.question_id", row["id"])
        root.set_attribute("eval.k", k)
        t0 = time.time()
        with tracer.start_as_current_span("retrieve") as span:
            span.set_attribute(kind, OpenInferenceSpanKindValues.RETRIEVER.value)
            span.set_attribute(SpanAttributes.INPUT_VALUE, row["question"])
            hits = rag_store.search(row["question"], k=k, include_back_matter=True, user_ids=user_ids,
                                    case=case, index=settings.EVIDENCE_INDEX)
            hits = [h for h in hits if h.get("score", 1.0) >= settings.ASK_MIN_SCORE]
            for i, h in enumerate(hits):
                p = f"retrieval.documents.{i}.document"
                span.set_attribute(f"{p}.id", str(h.get("chunk_id", "")))
                span.set_attribute(f"{p}.content", h.get("text", ""))
                span.set_attribute(f"{p}.score", float(h.get("score") or 0))
                span.set_attribute(f"{p}.metadata", json.dumps({
                    "file_name": h.get("file_name"), "pages": h.get("pages"), "case": h.get("case")}))
        t_retrieve = time.time() - t0
        if hits:
            answer, usage = rag_answer.call_llm(rag_answer.build_prompt(row["question"], hits),
                                                system=ask_api.EVIDENCE_PROMPT)
        else:
            answer, usage = "I couldn't find this in the uploaded documents.", {}
        root.set_attribute(SpanAttributes.OUTPUT_VALUE, answer)
        root_span_id = format(root.get_span_context().span_id, "016x")
    return {"contexts": [h.get("text", "") for h in hits], "files": [h.get("file_name") for h in hits],
            "answer": answer, "usage": usage or {}, "retrieve_s": round(t_retrieve, 2),
            "total_s": round(time.time() - t0, 2), "span_id": root_span_id}


def bedrock_finished(result):
    """RAGAS only recognises OpenAI/Vertex stop reasons; Bedrock Converse reports 'end_turn'.
    Treat a generation as unfinished only when Bedrock says it hit the token limit."""
    for gen_list in result.generations:
        for gen in gen_list:
            msg = getattr(gen, "message", None)
            meta = getattr(msg, "response_metadata", None) or {}
            reason = meta.get("stopReason") or (gen.generation_info or {}).get("finish_reason")
            if reason in ("max_tokens", "length"):
                return False
    return True


def ragas_scores(rows, results, judge_model):
    """RAGAS metrics with a Bedrock judge (LLM) and Titan embeddings. Returns one dict per question."""
    from langchain_aws import BedrockEmbeddings, ChatBedrockConverse
    from ragas import EvaluationDataset, RunConfig, evaluate
    from ragas.embeddings import LangchainEmbeddingsWrapper
    from ragas.llms import LangchainLLMWrapper
    from ragas.metrics import (AnswerCorrectness, Faithfulness, LLMContextPrecisionWithReference,
                               LLMContextRecall, ResponseRelevancy)

    llm = LangchainLLMWrapper(ChatBedrockConverse(model=judge_model, region_name=os.environ["AWS_REGION"],
                                                  temperature=0, max_tokens=4096),
                              is_finished_parser=bedrock_finished)
    emb = LangchainEmbeddingsWrapper(BedrockEmbeddings(model_id=settings.EMBED_MODEL_ID,
                                                       region_name=os.environ["AWS_REGION"]))
    data = EvaluationDataset.from_list([
        {"user_input": r["question"], "retrieved_contexts": res["contexts"] or [""],
         "response": res["answer"], "reference": r["reference"]}
        for r, res in zip(rows, results)])
    metrics = [LLMContextPrecisionWithReference(), LLMContextRecall(), Faithfulness(),
               ResponseRelevancy(), AnswerCorrectness()]
    out = evaluate(data, metrics=metrics, llm=llm, embeddings=emb,
                   run_config=RunConfig(max_workers=2, timeout=180), show_progress=True)
    return out.to_pandas().to_dict(orient="records")


def annotate_phoenix(base_url, span_id, scores):
    try:
        from phoenix.client import Client
        client = Client(base_url=base_url)
        for name, value in scores.items():
            if isinstance(value, (int, float)) and value == value:  # skip NaN
                client.spans.add_span_annotation(span_id=span_id, annotation_name=name,
                                                 annotator_kind="LLM", score=float(value))
    except Exception as e:  # annotations are a convenience; the report files are the record
        print(f"  (could not attach scores in Phoenix: {e})")


def mean(values):
    values = [v for v in values if isinstance(v, (int, float)) and v == v]
    return round(sum(values) / len(values), 3) if values else None


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--user-id", required=True, help="hashed user id that owns the test documents")
    ap.add_argument("--case", default=None, help="limit to one evidence folder, e.g. test")
    ap.add_argument("--expect-file", default="Harness-Ask-Test-Evidence.pdf",
                    help="file the answerable questions should retrieve (for hit rate)")
    ap.add_argument("--k", type=int, default=settings.ASK_DEFAULT_K)
    ap.add_argument("--limit", type=int, default=None)
    ap.add_argument("--set", default=str(HERE / "golden_set.jsonl"))
    ap.add_argument("--phoenix", default="http://localhost:6006")
    ap.add_argument("--project", default="harness-rag")
    ap.add_argument("--judge-model", default=settings.LLM_MODEL_ID)
    ap.add_argument("--no-ragas", action="store_true", help="trace only, skip scoring (cheapest)")
    ap.add_argument("--question", default=None,
                    help="ask one live question instead of the golden set (traced, prints the full answer, no scoring)")
    args = ap.parse_args()

    tracer = setup_tracing(f"{args.phoenix}/v1/traces", args.project)
    if args.question:
        res = run_question(tracer, {"id": "live", "question": args.question}, [args.user_id], args.k, args.case)
        print(f"\nQuestion: {args.question}\n\nAnswer ({res['total_s']}s, "
              f"{res['usage'].get('inputTokens', 0)} in / {res['usage'].get('outputTokens', 0)} out tokens):\n"
              f"{res['answer']}\n\nSources:")
        for i, (f, c) in enumerate(zip(res["files"], res["contexts"]), 1):
            print(f"  [{i}] {f}: {' '.join(c.split())[:110]}...")
        print(f"\nTrace: {args.phoenix} (project {args.project})")
        return
    rows = load_questions(args.set, args.limit)
    print(f"Running {len(rows)} questions, k={args.k}, traces -> {args.phoenix} (project {args.project})")
    results = []
    for r in rows:
        res = run_question(tracer, r, [args.user_id], args.k, args.case)
        results.append(res)
        print(f"  {r['id']}  {res['total_s']:>5}s  {res['usage'].get('inputTokens', 0):>5} in / "
              f"{res['usage'].get('outputTokens', 0):>4} out  {res['answer'][:70]!r}")

    # Stop tracing before RAGAS, so only the RAG questions (not the judge's grading calls) appear in Phoenix.
    from openinference.instrumentation.bedrock import BedrockInstrumentor
    BedrockInstrumentor().uninstrument()
    scores = ragas_scores(rows, results, args.judge_model) if not args.no_ragas else [{} for _ in rows]
    names = ["llm_context_precision_with_reference", "context_recall", "faithfulness",
             "answer_relevancy", "answer_correctness"]
    report = []
    for r, res, s in zip(rows, results, scores):
        refused = any(m in res["answer"].lower() for m in NOT_FOUND_MARKERS)
        row = {"id": r["id"], "question": r["question"], "answerable": r["answerable"],
               "hit": (args.expect_file in res["files"]) if r["answerable"] else None,
               "refusal_ok": (refused if not r["answerable"] else not refused),
               **{n: s.get(n) for n in names},
               "input_tokens": res["usage"].get("inputTokens"), "output_tokens": res["usage"].get("outputTokens"),
               "seconds": res["total_s"], "answer": res["answer"], "reference": r["reference"]}
        report.append(row)
        if s:
            annotate_phoenix(args.phoenix, res["span_id"], {n: s.get(n) for n in names})

    answerable = [x for x in report if x["answerable"]]
    summary = {
        "questions": len(report), "k": args.k,
        "hit_rate": mean([1.0 if x["hit"] else 0.0 for x in answerable]),
        "refusal_accuracy": mean([1.0 if x["refusal_ok"] else 0.0 for x in report if not x["answerable"]]),
        **{n: mean([x[n] for x in answerable]) for n in names},
        "avg_seconds": mean([x["seconds"] for x in report]),
        "avg_input_tokens": mean([x["input_tokens"] for x in report]),
    }
    out_dir = HERE / "reports"
    out_dir.mkdir(exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M")
    with open(out_dir / f"eval-{stamp}.csv", "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(report[0].keys()))
        w.writeheader()
        w.writerows(report)
    (out_dir / f"eval-{stamp}-summary.json").write_text(json.dumps(summary, indent=2))
    print("\nSummary (RAGAS metrics averaged over answerable questions):")
    for key, value in summary.items():
        print(f"  {key:<40} {value}")
    print(f"\nReport: {out_dir}/eval-{stamp}.csv   Traces: {args.phoenix}")


if __name__ == "__main__":
    main()
