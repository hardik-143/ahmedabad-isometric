"""Correlate the longest traced game callback with recorded blocking WebGL calls."""
import gzip
import json
import sys
from collections import Counter
from pathlib import Path


def light_counts(program_key):
    # Fixed Three.js r160 program cache schema. Shader defines precede
    # precision, so locate the prefix before reading the light counts.
    parts = program_key.split(',')
    for i, value in enumerate(parts):
        if value in ('highp', 'mediump', 'lowp') and len(parts) > i + 34:
            return parts[i + 33] + ' point / ' + parts[i + 34] + ' spot'
    return 'unknown'


def arrival_trace(folder, run):
    trace = run.get('trace')
    if not trace:
        return None

    with gzip.open(folder / trace, 'rt') as source:
        events = json.load(source)['traceEvents']
    stem = trace.removesuffix('.json.gz')
    marks = {
        event['name'].removeprefix(stem + ':'): event
        for event in events
        if event['cat'] == 'blink.user_timing' and event['name'].startswith(stem + ':')
    }
    frame = max(
        (event for event in events
         if event['name'] == 'FireAnimationFrame'
         and event['pid'] == marks['arrival']['pid'] and event['tid'] == marks['arrival']['tid']
         and marks['arrival']['ts'] <= event['ts'] < marks['drive']['ts']),
        key=lambda event: event.get('dur', 0),
    )
    start = marks['arrival']['args']['data']['startTime'] + (frame['ts'] - marks['arrival']['ts']) / 1000
    duration = frame['dur'] / 1000
    slow = [
        item for item in run['driver']['slow']
        if item['operation'] == 'getProgramInfoLog' and start <= item['at'] < start + duration
    ]
    return {
        'callbackMs': round(duration, 2),
        'programInfoCalls': len(slow),
        'programInfoMs': round(sum(item['ms'] for item in slow), 2),
        'cacheKeyLightCounts': dict(Counter(light_counts(item.get('key', '')) for item in slow)),
    }


def summarize(source):
    runs = json.loads(source.read_text())
    for run in runs:
        sample = run['sample']
        yield {
            'build': source.stem,
            'route': run['route'],
            'cache': run['pass'],
            'metres': round(run['distance'], 2),
            'buffer': sample['buffer'],
            'arrival': arrival_trace(source.parent, run),
            'driveLargestIntervalMs': sample['frame']['max'],
            'driveLargestCallbackMs': sample['cpu']['max'],
            'driveGpuP95Ms': sample['gpu']['p95'],
            'driveLongTasksMs': [task['ms'] for task in sample['longTasks']],
            'startupReadyMs': run.get('readyMs'),
            'audio': run.get('audio'),
            'chunkFetches': sample['chunkRequests'],
            'driveBufferSubData': run['driver']['totals'].get('drive:bufferSubData'),
        }


def main():
    rows = [row for label in sys.argv[1:] for row in summarize(Path(label))]
    print(json.dumps(rows, indent=2))


if __name__ == '__main__':
    main()
