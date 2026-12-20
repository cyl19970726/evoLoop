"""Coordinate merge-gate processes on the release host using its existing flock."""
import fcntl
import json
import os
from pathlib import Path
import pwd
import select
import sys
import time
import uuid
from contextlib import contextmanager


def try_lock(file):
    try:
        fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except BlockingIOError:
        return False


@contextmanager
def queue_guard(directory):
    guard = os.open(directory, os.O_RDONLY)
    try:
        fcntl.flock(guard, fcntl.LOCK_EX)
        yield
    finally:
        os.close(guard)


def live_tickets(directory, prune=False):
    rows = []
    for path in sorted(directory.glob("*.ticket")):
        with path.open("r") as ticket:
            if try_lock(ticket):
                if prune:
                    path.unlink()
            else:
                rows.append((path, json.load(ticket)))
    return rows


def report(status, **fields):
    print(json.dumps({"status": status, **fields}), flush=True)


def status(directory):
    if not directory.exists():
        report("snapshot", active=None, waiting=[])
        return
    with queue_guard(directory):
        now = time.monotonic()
        active, waiting = None, []
        for _, row in live_tickets(directory):
            enqueued = row.pop("enqueued")
            acquired = row.pop("acquired", None)
            row["waitSeconds"] = max(0, int((now if acquired is None else acquired) - enqueued))
            if acquired is None:
                waiting.append(row)
            else:
                active = {**row, "activeSeconds": max(0, int(now - acquired))}
        report("snapshot", active=active, waiting=waiting)


def save(ticket, row):
    ticket.seek(0)
    ticket.truncate()
    json.dump(row, ticket)
    ticket.flush()


def run(directory, lock_directory, entry, pr):
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    row = {"entry": entry, "pr": int(pr) if pr else None,
           "operator": pwd.getpwuid(os.geteuid()).pw_name, "pid": os.getppid(),
           "enqueued": time.monotonic()}
    lock_fd = os.open(lock_directory, os.O_RDONLY)
    try:
        with queue_guard(directory):
            path = directory / f"{time.monotonic_ns():020d}-{uuid.uuid4().hex}.ticket"
            ticket = path.open("x+")
            fcntl.flock(ticket, fcntl.LOCK_EX)
            save(ticket, row)
        try:
            queued = False
            while True:
                with queue_guard(directory):
                    if live_tickets(directory, prune=True)[0][0] == path and try_lock(lock_fd):
                        row["acquired"] = time.monotonic()
                        save(ticket, row)
                        break
                if entry != "manual":
                    report("busy")
                    return
                if not queued:
                    report("queued")
                    queued = True
                readable, _, _ = select.select([sys.stdin], [], [], 0.25)
                if readable and not sys.stdin.readline():
                    return
            report("active", waitSeconds=int(row["acquired"] - row["enqueued"]))
            sys.stdin.buffer.read()
        finally:
            with queue_guard(directory):
                path.unlink()
                ticket.close()
                os.close(lock_fd)
                lock_fd = None
    finally:
        if lock_fd is not None:
            os.close(lock_fd)


mode, raw_directory, *args = sys.argv[1:]
if mode == "status":
    status(Path(raw_directory))
else:
    run(Path(raw_directory), *args)
