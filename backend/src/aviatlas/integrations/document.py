"""A small document model for exports: rendered as Markdown for the preview and as the
destination's blocks for writing, so the preview shows exactly what will be written."""
from __future__ import annotations
from dataclasses import asdict, dataclass
import hashlib
import json
from typing import Literal

BlockKind = Literal["heading_2", "heading_3", "paragraph", "quote", "bulleted_list_item", "divider"]


@dataclass(frozen=True)
class Span:
    text: str
    link: str | None = None


@dataclass(frozen=True)
class Block:
    kind: BlockKind
    spans: tuple[Span, ...] = ()

    @classmethod
    def of(cls, kind: BlockKind, *parts: str | Span) -> Block:
        return cls(kind, tuple(p if isinstance(p, Span) else Span(p) for p in parts if p))


def _inline(spans) -> str:
    return "".join(f"[{s.text}]({s.link})" if s.link else s.text for s in spans)


def to_markdown(title: str, blocks: list[Block]) -> str:
    prefix = {"heading_2": "## ", "heading_3": "### ", "quote": "> ", "bulleted_list_item": "- ", "paragraph": ""}
    lines = [f"# {title}", ""]
    for i, block in enumerate(blocks):
        if block.kind == "divider":
            lines += ["---", ""]
            continue
        text = _inline(block.spans)
        if block.kind == "quote":
            text = text.replace("\n", "\n> ")
        lines.append(prefix[block.kind] + text)
        following = blocks[i + 1].kind if i + 1 < len(blocks) else None
        if not (block.kind == "bulleted_list_item" and following == "bulleted_list_item"):
            lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def content_hash(title: str, blocks: list[Block]) -> str:
    data = json.dumps({"title": title, "blocks": [asdict(b) for b in blocks]}, ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(data.encode()).hexdigest()
