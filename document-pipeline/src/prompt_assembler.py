"""Prompt assembler: builds the exact prompt sent to a model from versioned parts, in a fixed order.

Two kinds of prompt go through here:
  - Ask your evidence (Qwen3 235B): assemble_answer(), parts in src/prompt_parts/ with a "version: N" line;
  - the Harness model's three tasks (read, classify, write): harness_prompt(). Their system texts are the
    ones the model was trained on (article.STUDENT_PROMPT, evidence_document.CLASSIFY_PROMPT,
    harness_document.WRITER_PROMPT; the training data builders use the same constants). Each is versioned by
    a fingerprint of its text, and checked against TRAINED: a prompt that differs from what the live model
    learned is flagged (logged, and shown in the request status), because it can quietly lower accuracy.

  rules -> scenario instructions -> case facts -> numbered evidence [1]..[k] -> task / output format

Every part has a version (first line of its file in src/prompt_parts/, or the scenario's version), and
each prompt records the parts it used, e.g. "rules@1 + researcher-articles-judging@1 + task_answer@1".
The same inputs always give the same prompt; logs keep its hash and token counts, never its text.
The same assembler is meant to build fine-tuning data, so training and live prompts cannot drift apart.
"""
import functools
import hashlib
import os
from dataclasses import dataclass, field

from context_manager import estimate_tokens

HERE = os.path.dirname(os.path.abspath(__file__))
PARTS_DIR = os.environ.get("PROMPT_PARTS_DIR", os.path.join(HERE, "prompt_parts"))


@functools.lru_cache(maxsize=None)
def part(name):
    """(text, version) of src/prompt_parts/<name>.txt; its first line is 'version: N'."""
    with open(os.path.join(PARTS_DIR, f"{name}.txt"), encoding="utf-8") as f:
        first, _, body = f.read().partition("\n")
    if not first.startswith("version:"):
        raise ValueError(f"prompt part {name} must start with 'version: N'")
    return body.strip(), int(first.split(":", 1)[1])


def paper_name(h):
    if h.get("file_name"):
        return h["file_name"]
    name = (h.get("source_pdf") or "").rsplit("/", 1)[-1].rsplit(".", 1)[0]
    return name.replace("_", " ").strip()


# Fingerprints (first 8 hex of sha256) of the Harness prompts Harness model v2 was trained on.
TRAINED = {"read": "cde4b65d", "classify": "c0a01f57", "write": "e84e86ee"}
HARNESS_MAX_TOKENS = {"read": 1500, "classify": 1500, "write": 800}


def fingerprint(text):
    return hashlib.sha256(text.encode()).hexdigest()[:8]


def harness_system(task):
    """System text of a Harness task, from the same constants the training data was built with."""
    if task == "read":
        import article
        return article.STUDENT_PROMPT
    if task == "classify":
        import evidence_document
        return evidence_document.CLASSIFY_PROMPT
    if task == "write":
        import harness_document
        return harness_document.WRITER_PROMPT
    raise ValueError(f"unknown Harness task {task!r}")


def harness_read_message(text, beneficiary):
    """User text of the read task (same format as article.message, used in training)."""
    return f"Beneficiary: {beneficiary or 'unknown'}\n\n{text}"


def harness_classify_message(text, beneficiary):
    """User text of the classify task (same format as evidence_document.classify and make_v2_data)."""
    return f"Applicant: {beneficiary or 'not given'}\n\nDocument:\n{text}"


def harness_write_message(record, name):
    """User text of the write task (same format as harness_document.write_one and make_v2_data)."""
    import json
    return f"Beneficiary: {name}\n\nRecord:\n{json.dumps(record, ensure_ascii=False, indent=1)}"


@dataclass
class Prompt:
    system: str
    user: str
    parts: list = field(default_factory=list)
    sources: list = field(default_factory=list)       # hit for [1], [2], ... (the citation map)

    @property
    def ref(self):
        return " + ".join(self.parts)

    @property
    def hash(self):
        return hashlib.sha256((self.system + "\x00" + self.user).encode()).hexdigest()[:16]

    def tokens(self):
        return {"system": estimate_tokens(self.system), "user": estimate_tokens(self.user)}

    trained: bool = True                              # Harness: system text is the one the model learned

    def raw(self):
        """The whole prompt in Qwen3 chat format, for models called with InvokeModel (Harness)."""
        return qwen3_chat(self.system, self.user)


def evidence_block(hits):
    blocks = []
    for i, h in enumerate(hits, 1):
        pages = ", ".join(map(str, h.get("pages") or [])) or "n/a"
        section = " > ".join(h.get("headings") or []) or "n/a"
        blocks.append(f"[{i}] Document: {paper_name(h)} | Section: {section} | Pages: {pages}\n"
                      f"{(h.get('text') or '').strip()}")
    return "Sources:\n\n" + "\n\n".join(blocks)


def criteria_lines(criteria):
    text, _ = part("criteria")
    wanted = set(criteria)
    return "\n".join(line for line in text.splitlines() if line.split(":", 1)[0].strip() in wanted)


def assemble_answer(question, scenario, hits, criteria=(), case_facts=None):
    """Prompt for Ask your evidence (Qwen3 235B through Converse: system + user)."""
    rules, rv = part("rules")
    task, tv = part("task_answer")
    system = [rules]
    parts = [f"rules@{rv}", scenario.ref]
    if scenario.instructions:
        system.append(f"Applicant type: {scenario.description}. {scenario.instructions}")
    if criteria:
        _, cv = part("criteria")
        system.append("The question relates to these EB-1A criteria:\n" + criteria_lines(criteria))
        parts.append(f"criteria@{cv}")
    user = []
    if case_facts:
        user.append("Case facts:\n" + "\n".join(f"- {k}: {v}" for k, v in sorted(case_facts.items())))
        parts.append("case_facts")
    user.append(evidence_block(hits))
    user.append(task.format(question=question))
    parts.append(f"task_answer@{tv}")
    return Prompt(system="\n\n".join(system), user="\n\n".join(user), parts=parts, sources=list(hits))


def qwen3_chat(system, user):
    """Raw Qwen3 chat format with thinking off, for models called with InvokeModel (Harness v2)."""
    return (f"<|im_start|>system\n{system}<|im_end|>\n<|im_start|>user\n{user}<|im_end|>\n"
            "<|im_start|>assistant\n<think>\n\n</think>\n\n")


def harness_prompt(task, user):
    """Prompt for one Harness model call. task = read | classify | write; user = the task's user text."""
    system = harness_system(task)
    fp = fingerprint(system)
    return Prompt(system=system, user=user, parts=[f"harness_{task}#{fp}"], trained=(fp == TRAINED.get(task)))
