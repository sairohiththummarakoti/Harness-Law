"""RAG generation: answer a question from retrieved chunks with an LLM on Amazon Bedrock.

The model only sees the retrieved chunks, is told to answer from them alone and to
cite each claim as [n], where n is the number of the source chunk. Sources are
returned with their paper and pages so every statement can be checked.
"""
import re

import rag_store
import settings

SYSTEM_PROMPT = (
    "You answer questions using ONLY the numbered sources provided. "
    "Cite every factual statement with the source number in square brackets, e.g. [1] or [2][3]. "
    "If the sources do not contain the answer, say clearly that the provided documents do not cover it. "
    "Do not use outside knowledge. Be concise and precise; keep drug names, doses and numbers exactly as written."
)


def paper_name(source_pdf):
    """'s3://.../PMC123_Title_words.pdf' -> 'PMC123 Title words'."""
    name = (source_pdf or "").rsplit("/", 1)[-1].rsplit(".", 1)[0]
    return name.replace("_", " ").strip()


def build_prompt(question, hits):
    blocks = []
    for i, h in enumerate(hits, 1):
        pages = ", ".join(map(str, h.get("pages") or [])) or "n/a"
        section = " > ".join(h.get("headings") or []) or "n/a"
        blocks.append(f"[{i}] Paper: {paper_name(h.get('source_pdf'))} | Section: {section} | Pages: {pages}\n"
                      f"{h.get('text', '').strip()}")
    return "Sources:\n\n" + "\n\n".join(blocks) + f"\n\nQuestion: {question}\n\nAnswer with citations:"


def call_llm(prompt, system=SYSTEM_PROMPT, model_id=None):
    resp = rag_store.bedrock().converse(
        modelId=model_id or settings.LLM_MODEL_ID,
        system=[{"text": system}],
        messages=[{"role": "user", "content": [{"text": prompt}]}],
        inferenceConfig={"maxTokens": settings.LLM_MAX_TOKENS, "temperature": 0.1},
    )
    parts = resp["output"]["message"]["content"]
    return "".join(p.get("text", "") for p in parts).strip(), resp.get("usage", {})


def cited_numbers(answer):
    return sorted({int(n) for n in re.findall(r"\[(\d+)\]", answer)})


def answer(question, k=5, doc_id=None, include_back_matter=False, model_id=None):
    """Returns dict: answer, sources (the retrieved hits), cited (source numbers used), usage."""
    hits = rag_store.search(question, k=k, doc_id=doc_id, include_back_matter=include_back_matter)
    if not hits:
        return {"answer": "No relevant documents were found.", "sources": [], "cited": [], "usage": {}}
    text, usage = call_llm(build_prompt(question, hits), model_id=model_id)
    cited = [n for n in cited_numbers(text) if 1 <= n <= len(hits)]
    return {"answer": text, "sources": hits, "cited": cited, "usage": usage}
