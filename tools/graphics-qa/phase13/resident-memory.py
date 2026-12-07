"""Sample the OS resident size of one Chrome browser and its child processes on macOS."""
import argparse
import json
import re
import subprocess
import time
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path


def resident_sizes(browser):
    rows = subprocess.check_output(
        ['ps', '-axo', 'pid=,ppid=,rss=,command='], text=True
    ).splitlines()
    processes = {}
    children = defaultdict(list)
    for row in rows:
        fields = row.split(None, 3)
        if len(fields) != 4:
            continue
        pid, parent, kib = map(int, fields[:3])
        processes[pid] = (kib, fields[3])
        children[parent].append(pid)
    if browser not in processes or 'Google Chrome' not in processes[browser][1]:
        return None
    queue = [browser]
    sizes = defaultdict(list)
    while queue:
        pid = queue.pop()
        kib, command = processes[pid]
        process_type = re.search(r'(?:^| )--type=([^ ]+)', command)
        role = 'browser' if pid == browser else process_type[1] if process_type else 'other'
        sizes[role].append(round(kib / 1024, 2))
        queue.extend(children[pid])
    return dict(sizes)


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('browser_pid', type=int)
parser.add_argument('output', type=Path)
args = parser.parse_args()
samples = []
while (roles := resident_sizes(args.browser_pid)) is not None:
    samples.append({'utc': datetime.now(timezone.utc).isoformat(), 'rssMiB': roles})
    tmp = args.output.with_suffix('.tmp')
    tmp.write_text(json.dumps({'browserPid': args.browser_pid, 'samples': samples}, indent=2)+'\n')
    tmp.replace(args.output)
    time.sleep(60)
