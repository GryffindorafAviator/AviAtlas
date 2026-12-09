"""Check arithmetic stated in a claim by computing it (no model involved).

Recognized forms:
- an explicit equation: `12 + 30 = 42`, `(3 × 4) / 2 = 6`, `1,200 − 300 = 900`
- a share: `25% of 80 is 20`, `25% of 80 = 20`
- a change: `from 80 to 100, an increase of 25%` (increase/decrease/rise/fall/grow/drop/up/down)

The result is compared at the precision the claim states (`33.3%` passes for 33.33…).
A correct calculation shows the arithmetic is right, not that its inputs are true;
`operands_cited` says whether the inputs appear in the cited text.
"""
from __future__ import annotations
import ast
from dataclasses import dataclass
import operator
import re

_NUM = r"-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?"
_OPS = {"+": "+", "-": "-", "−": "-", "–": "-", "×": "*", "x": "*", "*": "*", "·": "*", "/": "/", "÷": "/"}
_EXPRESSION = re.compile(rf"((?:\(\s*)*(?:{_NUM})(?:\s*\)*\s*[-+−–×x*·/÷]\s*\(*\s*(?:{_NUM})\s*\)*)+)\s*=\s*({_NUM})%?")
_SHARE = re.compile(rf"({_NUM})\s*%\s*of\s*({_NUM})\s*(?:is|=|equals|are)\s*(?:about\s*|approximately\s*|~\s*)?({_NUM})", re.I)
_CHANGE = re.compile(
    rf"from\s*({_NUM})\s*%?\s*to\s*({_NUM})\s*%?[^.;。]{{0,60}}?"
    rf"\b(increase|increased|rise|rose|grew|growth|gain|up|decrease|decreased|fall|fell|drop|dropped|decline|declined|down|reduction)\b"
    rf"[^.;。\d]{{0,20}}?({_NUM})\s*%", re.I)
_DOWN = {"decrease", "decreased", "fall", "fell", "drop", "dropped", "decline", "declined", "down", "reduction"}
_BINARY = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul, ast.Div: operator.truediv}


@dataclass
class Computation:
    expression: str
    stated: float
    computed: float | None
    correct: bool
    operands: list[str]
    operands_cited: bool = False


def _number(text: str) -> float:
    return float(text.replace(",", ""))


def _decimals(text: str) -> int:
    return len(text.split(".", 1)[1]) if "." in text else 0


def _matches(stated_text: str, computed: float) -> bool:
    """Equal at the stated precision: half a unit of the last stated digit, at least 0.5% relative."""
    stated = _number(stated_text)
    tolerance = max(0.5 * 10 ** -_decimals(stated_text), abs(stated) * 0.005)
    return abs(computed - stated) <= tolerance


def _evaluate(expression: str) -> float | None:
    """Numbers, + - * /, and parentheses only; anything else is not evaluated."""
    def visit(node):
        if isinstance(node, ast.Expression):
            return visit(node.body)
        if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
            return float(node.value)
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub):
            return -visit(node.operand)
        if isinstance(node, ast.BinOp) and type(node.op) in _BINARY:
            return _BINARY[type(node.op)](visit(node.left), visit(node.right))
        raise ValueError("unsupported expression")
    try:
        return visit(ast.parse(expression, mode="eval"))
    except (SyntaxError, ValueError, ZeroDivisionError, RecursionError):
        return None


def computations(claim: str) -> list[Computation]:
    found: list[Computation] = []
    for match in _EXPRESSION.finditer(claim):
        left, stated = match.group(1), match.group(2)
        operands = re.findall(_NUM, left)
        python = "".join(_OPS.get(ch, ch) for ch in left.replace(",", ""))
        value = _evaluate(python)
        if value is not None:
            found.append(Computation(match.group(0).strip(), _number(stated), round(value, 6), _matches(stated, value), operands))
    for match in _SHARE.finditer(claim):
        percent, base, stated = match.groups()
        value = _number(percent) / 100 * _number(base)
        found.append(Computation(match.group(0).strip(), _number(stated), round(value, 6), _matches(stated, value), [percent, base]))
    for match in _CHANGE.finditer(claim):
        start, end, word, stated = match.groups()
        if _number(start) == 0 or all(re.fullmatch(r"(19|20)\d\d", n) for n in (start, end)):
            continue  # "from 2014 to 2017" is a period, not the values that changed
        value = (_number(end) - _number(start)) / abs(_number(start)) * 100
        signed = -_number(stated) if word.lower() in _DOWN else _number(stated)
        stated_text = f"-{stated}" if word.lower() in _DOWN and not stated.startswith("-") else stated
        found.append(Computation(match.group(0).strip(), signed, round(value, 6), _matches(stated_text, value), [start, end]))
    return found


def check(claim: str, cited_text: str) -> list[Computation]:
    """Computations in the claim, with whether their inputs appear in the cited text."""
    cited = cited_text.replace(",", "")
    results = computations(claim)
    for c in results:
        c.operands_cited = bool(cited) and all(o.replace(",", "").lstrip("-") in cited for o in c.operands)
    return results
