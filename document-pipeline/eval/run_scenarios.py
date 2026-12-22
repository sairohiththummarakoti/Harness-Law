"""Scenario test runner for the context manager and prompt assembler.

Offline (default, free, runs in CI):
  python eval/run_scenarios.py
  For each case in eval/scenarios/sample_cases.jsonl (fictional applicants): checks the scenario chosen,
  the criteria detected, that seeded bad chunks (scrambled, duplicate, too short, not text) are dropped and
  that the right sources are kept. The chunks come from the case file, so no AWS call is made.

Live (your AWS login; compares the current rag-ask path v1 with v2 on a real case):
  python eval/run_scenarios.py --live --user-id <64-hex> [--case <folder>] [--questions eval/golden_set.jsonl]
  Prints, per question: sources kept by v1 and v2, what v2 dropped and why, and both answers.
  Use a case with fictional or consented data; answers are printed to your terminal only.
"""
import argparse
import json
import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "src"))
os.environ.setdefault("AWS_REGION", "us-east-2")
os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-2")
os.environ.setdefault("EVIDENCE_INDEX", "evidence-chunks")
os.environ.setdefault("VECTOR_STORE", "s3vectors")

import context_manager  # noqa: E402
import prompt_assembler  # noqa: E402
import scenario_router  # noqa: E402


def offline(path):
    cases = [json.loads(line) for line in open(path) if line.strip()]
    totals = {"scenario": 0, "criteria": 0, "bad_dropped": 0, "bad_total": 0, "kept_ok": 0, "kept_total": 0}
    print(f"{'case':<5}{'scenario':<34}{'route':<7}{'crit':<6}{'bad dropped':<13}{'right kept':<11}")
    for c in cases:
        scenario, _ = scenario_router.pick(c["question"])
        crit = scenario_router.criteria_in(c["question"])
        chunks = c["chunks"]
        ctx = context_manager.gather(c["question"], scenario, crit, k=6, user_ids=["t"], min_score=0.5,
                                     search=lambda q, **kw: [dict(x) for x in chunks])
        kept = {h["chunk_id"] for h in ctx.hits}
        bad = [x["chunk_id"] for x in chunks if x.get("bad")]
        route_ok = scenario.id == c["expect_scenario"]
        crit_ok = set(c["expect_criteria"]) <= set(crit)
        bad_dropped = sum(1 for b in bad if b not in kept)
        right = sum(1 for k in c["expect_kept"] if k in kept)
        totals["scenario"] += route_ok
        totals["criteria"] += crit_ok
        totals["bad_dropped"] += bad_dropped
        totals["bad_total"] += len(bad)
        totals["kept_ok"] += right
        totals["kept_total"] += len(c["expect_kept"])
        prompt_assembler.assemble_answer(c["question"], scenario, ctx.hits, crit)     # must build
        bad_col = f"{bad_dropped}/{len(bad)}"
        kept_col = f"{right}/{len(c['expect_kept'])}"
        print(f"{c['id']:<5}{scenario.id:<34}{'ok' if route_ok else 'MISS':<7}{'ok' if crit_ok else 'MISS':<6}"
              f"{bad_col:<13}{kept_col:<11}")
    n = len(cases)
    print(f"\nscenario routing  {totals['scenario']}/{n}")
    print(f"criteria detected {totals['criteria']}/{n}")
    print(f"bad chunks dropped {totals['bad_dropped']}/{totals['bad_total']}")
    print(f"right sources kept {totals['kept_ok']}/{totals['kept_total']}")
    ok = (totals["scenario"] == n and totals["criteria"] == n and totals["bad_dropped"] == totals["bad_total"]
          and totals["kept_ok"] == totals["kept_total"])
    return 0 if ok else 1


def live(args):
    import ask_api
    import settings
    questions = [json.loads(line) for line in open(args.questions) if line.strip()]
    for q in questions[: args.limit or None]:
        req = {"question": q["question"], "user_ids": [args.user_id], "case": args.case, "file_id": None,
               "k": settings.ASK_DEFAULT_K, "role": "owner", "actor_id": "", "scenario": args.scenario,
               "case_criteria": []}
        print("=" * 100 + f"\n{q.get('id', '')}  {q['question']}")
        for mode in ("v1", "v2"):
            settings.ASK_CONTEXT = mode
            out = ask_api.ask(dict(req))
            files = [c["file_name"] for c in out["citations"]]
            print(f"\n[{mode}] sources {len(files)}: {files}")
            if mode == "v2":
                ctx = out.get("context", {})
                print(f"[v2] scenario {ctx.get('scenario')}  criteria {ctx.get('criteria')}  "
                      f"searches {ctx.get('searches')}  dropped {ctx.get('dropped')}  parts {ctx.get('parts', '-')}")
                print(f"[v2] pipeline {ctx.get('pipeline')}  reranker {ctx.get('reranker')}  alpha {ctx.get('alpha')}  "
                      f"tau {ctx.get('tau')}  stages {ctx.get('stages')}")
            print(f"[{mode}] answer: {out['answer'][:700]}")
        if q.get("reference"):
            print(f"\n[reference] {q['reference']}")
    return 0


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--cases", default=str(HERE / "scenarios" / "sample_cases.jsonl"))
    ap.add_argument("--live", action="store_true")
    ap.add_argument("--user-id")
    ap.add_argument("--case")
    ap.add_argument("--scenario")
    ap.add_argument("--questions", default=str(HERE / "golden_set.jsonl"))
    ap.add_argument("--limit", type=int, default=0)
    a = ap.parse_args()
    if a.live and not a.user_id:
        ap.error("--live needs --user-id")
    sys.exit(live(a) if a.live else offline(a.cases))
