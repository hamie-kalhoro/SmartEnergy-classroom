"""Summaries of the board's recorded sensor events for the hardware analytics view.

Read-only: it uses the local events file kept by hardware_store and nothing else, so it
cannot change the board, the forecast model or the website's database.
"""
from datetime import datetime, timedelta

from hardware_bridge import devices_for_load, load_for_students
from hardware_store import SESSION_GAP_SECONDS, store as default_store

RANGES = ('today', '7d', 'all')
DEVICE_COUNT = 4


def range_start(name, now=None):
    """Epoch seconds at which a named range begins, in the server's local time."""
    now = now or datetime.now()
    if name == 'today':
        return now.replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
    if name == '7d':
        return (now - timedelta(days=7)).timestamp()
    return 0


def _iso(at):
    return datetime.fromtimestamp(at).astimezone().isoformat()


def _devices_on(students):
    devices = devices_for_load(load_for_students(students))
    return sum(devices.values())


def build_sessions(rows):
    """Group events into sessions and check that each count step moves by exactly one.

    The count carries over between sessions and only returns to zero when the board
    restarts, which is how the firmware keeps it.
    """
    sessions, current, count = [], None, 0
    for at, event_type, students in rows:
        if event_type == 'boot':
            count = 0
            if current:
                current['restart_after'] = True
            current = None
            continue
        if current is None or at - current['last_at'] > SESSION_GAP_SECONDS:
            current = {
                'start_at': at, 'last_at': at, 'start_count': count, 'entries': 0, 'exits': 0,
                'peak': count, 'steps': 0, 'consistent': 0, 'jumps': [], 'points': [(at, count)],
                'stage_seconds': {0: 0.0, 50: 0.0, 100: 0.0}, 'device_seconds': 0.0, 'restart_after': False,
            }
            sessions.append(current)

        previous_at, previous_count = current['points'][-1]
        span = at - previous_at
        current['stage_seconds'][load_for_students(previous_count)] += span
        current['device_seconds'] += span * _devices_on(previous_count)

        expected = count + (1 if event_type == 'entry' else -1)
        new_count = expected if students is None else students
        current['steps'] += 1
        if new_count == expected:
            current['consistent'] += 1
        else:
            current['jumps'].append({'at': _iso(at), 'from': count, 'to': new_count, 'type': event_type})
        current['entries' if event_type == 'entry' else 'exits'] += 1
        count = max(0, new_count)
        current['peak'] = max(current['peak'], count)
        current['last_at'] = at
        current['points'].append((at, count))
    return sessions


def _session_view(index, session):
    duration = session['last_at'] - session['start_at']
    devices_possible = duration * DEVICE_COUNT
    return {
        'id': index + 1,
        'start': _iso(session['start_at']),
        'end': _iso(session['last_at']),
        'duration_seconds': round(duration, 1),
        'entries': session['entries'],
        'exits': session['exits'],
        'peak': session['peak'],
        'start_count': session['start_count'],
        'end_count': session['points'][-1][1],
        'steps': session['steps'],
        'consistent_steps': session['consistent'],
        'jumps': session['jumps'],
        'restart_after': session['restart_after'],
        'stage_seconds': {str(k): round(v, 1) for k, v in session['stage_seconds'].items()},
        'device_time_saved': None if devices_possible == 0 else 1 - session['device_seconds'] / devices_possible,
        'timeline': [
            {'minute': round((at - session['start_at']) / 60, 3), 'students': students, 'load': load_for_students(students)}
            for at, students in session['points']
        ],
    }


def summarize(range_name='all', event_store=default_store, now=None):
    if range_name not in RANGES:
        raise ValueError(f'range must be one of {", ".join(RANGES)}')
    since = range_start(range_name, now)
    rows = event_store.load_events()
    all_sessions = build_sessions(rows)
    chosen = [(i, s) for i, s in enumerate(all_sessions) if s['last_at'] >= since]
    sessions = [_session_view(i, s) for i, s in chosen]

    in_range = [r for r in rows if r[0] >= since]
    hourly_entries, hourly_exits = [0] * 24, [0] * 24
    for at, event_type, _ in in_range:
        hour = datetime.fromtimestamp(at).hour
        if event_type == 'entry':
            hourly_entries[hour] += 1
        elif event_type == 'exit':
            hourly_exits[hour] += 1

    stage_seconds = {'0': 0.0, '50': 0.0, '100': 0.0}
    device_seconds = possible_seconds = 0.0
    for _, s in chosen:
        for load, seconds in s['stage_seconds'].items():
            stage_seconds[str(load)] += seconds
        device_seconds += s['device_seconds']
        possible_seconds += (s['last_at'] - s['start_at']) * DEVICE_COUNT

    steps = sum(s['steps'] for s in sessions)
    consistent = sum(s['consistent_steps'] for s in sessions)
    entries = sum(1 for r in in_range if r[1] == 'entry')
    exits = sum(1 for r in in_range if r[1] == 'exit')

    return {
        'range': range_name,
        'generated_at': datetime.now().astimezone().isoformat(),
        'kpis': {
            'sessions': len(sessions),
            'entries': entries,
            'exits': exits,
            'peak_students': max((s['peak'] for s in sessions), default=0),
            'monitored_seconds': round(sum(s['duration_seconds'] for s in sessions), 1),
            'steps': steps,
            'consistent_steps': consistent,
            'count_jumps': steps - consistent,
            'restarts': sum(1 for r in in_range if r[1] == 'boot'),
            'device_time_saved': None if possible_seconds == 0 else 1 - device_seconds / possible_seconds,
            'first_event': _iso(in_range[0][0]) if in_range else None,
            'last_event': _iso(in_range[-1][0]) if in_range else None,
        },
        'stage_seconds': {k: round(v, 1) for k, v in stage_seconds.items()},
        'hourly': {'entries': hourly_entries, 'exits': hourly_exits},
        'sessions': sessions,
    }
