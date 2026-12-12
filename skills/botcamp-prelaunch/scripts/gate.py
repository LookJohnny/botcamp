"""Build and check a BotCamp release evidence ledger. No product or network access."""

import argparse
import json
import sys
from pathlib import Path


# Required evidence types are independent. For example, two local workers
# can exercise collaboration without proving that two physical devices work.
CORE = {
    "candidate": ["review"],
    "ci": ["ci"],
    "changes": ["review", "isolated"],
    "config": ["review", "target"],
    "entry": ["headless"],
    "recovery": ["restore"],
    "operations": ["review", "target"],
}
TARGETS = {
    "macos": ["artifact", "device"],
    "portable": ["artifact"],
    "web": ["browser"],
    "cloud": ["target"],
    "private": ["target"],
}
FEATURES = {
    "messaging": ["isolated"],
    "discovery": ["isolated"],
    "collaboration": ["headless", "isolated"],
    "agent": ["isolated"],
    "memory": ["isolated"],
    "sync": ["isolated"],
    "commerce": ["isolated"],
    "billing": ["sandbox"],
    "scale": ["measured"],
}


def plan(args):
    targets = sorted(set(args.targets))
    required = {**CORE, **{name: TARGETS[name] for name in targets}}
    features = {name: list(kinds) for name, kinds in FEATURES.items()}
    if {"macos", "web"}.intersection(targets):
        required["experience"] = ["ui"]
        if args.stage == "public":
            required["usability"] = ["participant"]
    if args.stage in ("pilot", "public"):
        features["agent"].append("live_model")
        features["collaboration"].extend(["two_devices", "live_model"])
    if args.stage == "public":
        features["scale"].append("target")
    return {
        "schema": 1, "candidate": args.candidate, "stage": args.stage,
        "targets": targets,
        "checks": {
            name: {"status": "UNTESTED", "note": "", "evidence": dict.fromkeys(kinds, "")}
            for name, kinds in {**required, **features}.items()
        },
        "findings": [],
    }


def text(value):
    return isinstance(value, str) and value.strip().casefold() not in {
        "", "-", "—", "...", "…", "?", "todo", "tbd", "pending", "unknown", "skip",
        "pass", "ok", "none", "null", "n/a", "na", "untested", "blocked",
        "待补", "待定", "未测", "待测", "待补充", "不适用", "无", "通过", "已通过",
    }


def evaluate(actual, expected):
    if not isinstance(actual, dict) or set(actual) != set(expected):
        raise ValueError("记录缺字段或包含未识别的字段")
    if type(actual["schema"]) is not int:
        raise ValueError("schema 须为整数")
    for key in ("schema", "candidate", "stage", "targets"):
        if actual[key] != expected[key]:
            raise ValueError(f"{key} 与本次候选或验收范围不一致")
    checks = actual["checks"]
    if not isinstance(checks, dict) or set(checks) != set(expected["checks"]):
        raise ValueError("检查项与计划不一致，请保留每一项，包括未测项")
    blockers = []
    excluded = []
    for name, template in expected["checks"].items():
        row = checks[name]
        if not isinstance(row, dict) or set(row) != set(template):
            raise ValueError(f"{name} 的记录字段不完整或有误")
        evidence = row["evidence"]
        if not isinstance(evidence, dict) or set(evidence) != set(template["evidence"]):
            raise ValueError(f"{name} 的证据种类与计划不一致")
        if not all(isinstance(v, str) for v in [row["note"], *evidence.values()]):
            raise ValueError(f"{name} 的说明和证据引用须为字符串")
        status = row["status"]
        if status == "PASS":
            missing = [kind for kind, value in evidence.items() if not text(value)]
            if missing:
                blockers.append(f"{name} 缺证据 {', '.join(missing)}")
        elif status == "NA":
            if name not in FEATURES or not text(row["note"]):
                blockers.append(f"{name} 不可豁免或缺少范围依据")
            else:
                excluded.append(name)
        elif status in ("UNTESTED", "BLOCKED", "FAIL"):
            blockers.append(f"{name} {status}")
        else:
            raise ValueError(f"{name} 的状态无效")
    if not (set(FEATURES) - {"scale"} - set(excluded)):
        blockers.append("未覆盖任何产品能力")
    if not isinstance(actual["findings"], list):
        raise ValueError("findings 须为数组")
    for index, item in enumerate(actual["findings"], 1):
        if (not isinstance(item, dict) or item.get("priority") not in ("P0", "P1", "P2", "P3")
                or not text(item.get("summary"))):
            raise ValueError(f"第 {index} 条未解决问题缺少有效 priority 或 summary")
        if item["priority"] in ("P0", "P1"):
            blockers.append(f"{item['priority']} #{index} {item['summary']}")
    return {
        "decision": "NOT READY" if blockers else "READY",
        "candidate": actual["candidate"], "stage": actual["stage"], "targets": actual["targets"],
        "blockers": blockers, "excluded": excluded, "open_findings": len(actual["findings"]),
    }


def unique_keys(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError(f"重复的 JSON 键 {key}")
        obj[key] = value
    return obj


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["plan", "check"])
    parser.add_argument("ledger", nargs="?", type=Path)
    parser.add_argument("--candidate", required=True)
    parser.add_argument("--stage", choices=["internal", "pilot", "public"], required=True)
    parser.add_argument("--targets", choices=sorted(TARGETS), nargs="+", required=True)
    args = parser.parse_args()
    if not text(args.candidate) or (args.action == "check") != bool(args.ledger):
        parser.error("请指定候选标识，且仅在 check 时提供记录文件")
    expected = plan(args)
    if args.action == "plan":
        print(json.dumps(expected, ensure_ascii=False, indent=2))
        return 0
    try:
        actual = json.loads(args.ledger.read_text(encoding="utf-8"), object_pairs_hook=unique_keys)
        result = evaluate(actual, expected)
    except (OSError, ValueError, RecursionError) as exc:
        print(json.dumps({"decision": "NOT READY", "error": str(exc)}, ensure_ascii=False))
        return 2
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 1 if result["blockers"] else 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="backslashreplace")
    sys.exit(main())
