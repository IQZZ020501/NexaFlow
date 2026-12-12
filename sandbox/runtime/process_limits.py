"""Bound tasks in this guest even when several Docker guests share UID 65532."""

import resource
from pathlib import Path

CGROUP = Path("/sys/fs/cgroup")
MAX_GUEST_TASKS = 96


class ProcessBudget:
    def __init__(self, limit):
        self.limit = limit
        self.current = None
        # Linux RLIMIT_NPROC charges every thread of the same real UID on the
        # host. Use guest-local accounting only behind a bounded PID controller.
        for root in (CGROUP, CGROUP / "pids"):
            try:
                cap = int((root / "pids.max").read_text())
                current = root / "pids.current"
                baseline = int(current.read_text())
            except (OSError, ValueError):
                continue
            if 0 < baseline <= cap <= MAX_GUEST_TASKS:
                self.current = current
                self.ceiling = min(cap, baseline + limit)
                break

    def apply_in_child(self):
        if self.current is None:
            resource.setrlimit(resource.RLIMIT_NPROC, (self.limit,) * 2)

    def exceeded(self):
        if self.current is None:
            return False
        try:
            return int(self.current.read_text()) > self.ceiling
        except (OSError, ValueError):
            return True
