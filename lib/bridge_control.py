"""Portable task cancellation. The control channel never takes the GUI lock."""
import threading
import time
from collections import OrderedDict


class TaskCancelled(Exception):
    pass


class Task:
    def __init__(self, task_id, timeout_ms=180000, cancelled=None):
        if not isinstance(task_id, str) or not 16 <= len(task_id) <= 128:
            raise ValueError("invalid task identity")
        if not isinstance(timeout_ms, (int, float)) or not 0 < timeout_ms <= 3600000:
            raise ValueError("invalid task timeout")
        self.id = task_id
        self.deadline = time.monotonic() + timeout_ms / 1000
        self.cancelled = cancelled
        self.event = threading.Event()
        self.state = "queued"
        self.dispatched = False
        self.finished_at = None

    def check(self):
        if self.event.is_set() or time.monotonic() >= self.deadline or (self.cancelled and self.cancelled()):
            self.event.set()
            raise TaskCancelled("task cancelled or deadline exceeded")

    def result(self):
        return {"task_id": self.id, "state": self.state,
                "stop_confirmed": self.state in ("finished", "cancelled"),
                "may_have_applied": self.dispatched,
                "remaining_ms": max(0, int((self.deadline - time.monotonic()) * 1000))}


class TaskRegistry:
    def __init__(self, history_limit=4096):
        self.lock = threading.Lock()
        self.tasks = {}
        self.history = OrderedDict()
        self.cancelled_before_start = OrderedDict()
        self.history_limit = history_limit

    def _prune(self):
        cutoff = time.monotonic() - 600
        for entries in (self.history, self.cancelled_before_start):
            while entries and next(iter(entries.values())).finished_at <= cutoff:
                entries.popitem(last=False)

    def begin(self, task_id, timeout_ms):
        with self.lock:
            self._prune()
            if task_id in self.tasks or task_id in self.history or task_id in self.cancelled_before_start:
                raise TaskCancelled("task identity already used; no replay")
            if len(self.tasks) >= 4096:
                raise RuntimeError("active task registry capacity reached")
            task = Task(task_id, timeout_ms)
            self.tasks[task_id] = task
            return task

    def finish(self, task):
        with self.lock:
            task.state = "cancelled" if task.event.is_set() else "finished"
            task.finished_at = time.monotonic()
            if self.tasks.get(task.id) is task:
                del self.tasks[task.id]
                self._prune()
                if len(self.history) >= self.history_limit:
                    self.history.popitem(last=False)
                self.history[task.id] = task
            return task.result()

    def control(self, task_id, cancel=False):
        if not isinstance(task_id, str) or not 16 <= len(task_id) <= 128:
            raise ValueError("invalid task identity")
        with self.lock:
            self._prune()
            task = self.tasks.get(task_id) or self.history.get(task_id) or self.cancelled_before_start.get(task_id)
            if task is None:
                if not cancel:
                    return {"task_id": task_id, "state": "unknown", "stop_confirmed": False}
                # A cancellation can overtake its queued request. Retain a
                # tombstone so that late delivery cannot start the action.
                if len(self.cancelled_before_start) >= 4096:
                    raise RuntimeError("pending cancellation capacity reached")
                task = Task(task_id)
                task.state, task.finished_at = "cancelled", time.monotonic()
                self.cancelled_before_start[task_id] = task
            if cancel and self.tasks.get(task_id) is task:
                task.event.set()
            return task.result()


TASKS = TaskRegistry()
LOCAL = threading.local()


def check_task():
    task = getattr(LOCAL, "task", None)
    if task:
        task.check()


def task_sleep(seconds):
    seconds = float(seconds)
    if seconds < 0:
        raise ValueError("sleep must be nonnegative")
    task = getattr(LOCAL, "task", None)
    if not task:
        return time.sleep(seconds)
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        task.check()
        task.event.wait(min(0.05, end - time.monotonic()))
    task.check()
