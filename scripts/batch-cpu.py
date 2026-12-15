#!/usr/bin/env python3
"""Opt in a deferrable local batch to a bounded set of CPUs; never repin the service."""
import json
import os
import sys
from pathlib import Path


def choose(allowed, cpu_max):
    quota, period = cpu_max.split()
    period = int(period)
    if period <= 0 or len(allowed) < 4 or (quota != "max" and int(quota) < 4 * period):
        raise ValueError("defer the job: fewer than four effective CPUs")
    return sorted(allowed)[:2]


def main(args):
    if args != ["--show"] and (len(args) < 2 or args[0] != "--"):
        raise ValueError("usage: batch-cpu.py --show | -- COMMAND [ARG...]")
    if not hasattr(os, "sched_getaffinity") or not hasattr(os, "sched_setaffinity"):
        raise ValueError("Linux CPU affinity required")
    allowed = sorted(os.sched_getaffinity(0))
    limit = Path("/sys/fs/cgroup/cpu.max").read_text(encoding="ascii").strip()
    selected = choose(allowed, limit)
    if args == ["--show"]:
        print(json.dumps(dict(allowed=allowed, cpuMax=limit, selected=selected)))
        return
    os.sched_setaffinity(0, selected)
    if os.sched_getaffinity(0) != set(selected):
        raise ValueError("failed to restrict batch affinity")
    os.execvp(args[1], args[1:])


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except (ValueError, OSError) as error:
        sys.exit(str(error))
