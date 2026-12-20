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

# Older macOS Python gives each process its own time.monotonic() origin.
# Ticket writers and independent status readers must all sample the kernel clock.
QUEUE_CLOCK = "CLOCK_MONOTONIC"
NANOSECONDS_PER_SECOND = 1_000_000_000


def queue_clock():
    return time.clock_gettime_ns(time.CLOCK_MONOTONIC)


def elapsed_seconds(start, end):
    if start is None or end is None or end < start:
        return None
    return (end - start) // NANOSECONDS_PER_SECOND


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
        now = queue_clock()
        active, waiting = None, []
        for _, row in live_tickets(directory):
            enqueued = row.pop("enqueued")
            acquired = row.pop("acquired", None)
            shared_clock = row.pop("clock", None) == QUEUE_CLOCK
            row["waitSeconds"] = elapsed_seconds(enqueued, now if acquired is None else acquired) if shared_clock else None
            if acquired is None:
                waiting.append(row)
            else:
                active = {**row, "activeSeconds": elapsed_seconds(acquired, now) if shared_clock else None}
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
           "clock": QUEUE_CLOCK}
    lock_fd = os.open(lock_directory, os.O_RDONLY)
    try:
        with queue_guard(directory):
            row["enqueued"] = queue_clock()
            path = directory / f"{row['enqueued']:020d}-{uuid.uuid4().hex}.ticket"
            ticket = path.open("x+")
            fcntl.flock(ticket, fcntl.LOCK_EX)
            save(ticket, row)
        try:
            queued = False
            while True:
                with queue_guard(directory):
                    if live_tickets(directory, prune=True)[0][0] == path and try_lock(lock_fd):
                        row["acquired"] = queue_clock()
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
            report("active", waitSeconds=elapsed_seconds(row["enqueued"], row["acquired"]))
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
