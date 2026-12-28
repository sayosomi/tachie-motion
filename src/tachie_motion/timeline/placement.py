"""Half-open dialogue intervals. Row numbers break ties at equal starts."""
from collections import defaultdict
from dataclasses import dataclass
from heapq import heappop, heappush


def silences(intervals, end):
    """Yield (preceding row index or None, length) outside the union of speech."""
    owner, cursor = None, 0
    for index, (start, stop) in enumerate(intervals):
        if cursor < start:
            yield owner, start - cursor
        if stop > cursor:
            owner, cursor = index, stop
    if end < cursor:
        raise ValueError("セリフがタイムラインの終端を超えています。")
    if end > cursor:
        yield owner, end - cursor


@dataclass
class Placement:
    end: int
    # Start frame -> (wait key, frame count)
    pauses: dict
    # Actor ID -> [(timeline start, end, source row index)]
    video: dict
    # Each lane holds (speaker ID or None, row indexes).
    audio: list


def plan(rows, fps, waits, cast, include_unassigned):
    if not any("timelineStart" in row for row in rows):
        return None
    intervals = []
    starting, ending = defaultdict(list), defaultdict(list)
    speakers, free = defaultdict(list), []
    anonymous = []
    for index, row in enumerate(rows):
        start = row.get("timelineStart")
        edit = row.get("sourceRange")
        if (type(start) is not int or start < 0 or (index and start < intervals[-1][0])
                or not isinstance(edit, dict) or edit.get("rate") != fps
                or type(edit.get("duration")) is not int or edit["duration"] <= 0):
            raise ValueError("タイムラインの開始位置・順番・使用範囲が不正です。")
        stop = start + edit["duration"]
        if stop >= 2**53:
            raise ValueError("タイムラインが長すぎます。")
        intervals.append((start, stop))
        starting[start].append(index)
        ending[stop].append(index)
        actor = row["speakerId"]
        if actor is None:
            if free and free[0][0] <= start:
                _, lane = heappop(free)
            else:
                lane = len(anonymous)
                anonymous.append([])
            anonymous[lane].append(index)
            heappush(free, (stop, lane))
        else:
            lane = speakers[actor]
            if lane and intervals[lane[-1]][1] > start:
                raise ValueError(f"{lane[-1]+1}件目と{index+1}件目で同じ話者のセリフが重なっています。")
            lane.append(index)

    # The first row to reach the final frame owns the optional tail.
    last = max(range(len(rows)), key=lambda i: intervals[i][1])
    end = intervals[last][1] + waits.get(rows[last]["id"], (0,))[0]
    if end >= 2**53:
        raise ValueError("タイムラインが長すぎます。")
    expected, pauses = {}, {}
    for i, length in silences(intervals, end):
        key = None if i is None else rows[i]["id"]
        expected[key] = length
        pauses[0 if i is None else intervals[i][1]] = (key, length)
    if expected != {key: value[0] for key, value in waits.items()}:
        raise ValueError("待機がタイムラインの空白と一致しません。")

    audio = [(c["id"], speakers[c["id"]]) for c in cast if c["id"] in speakers]
    if include_unassigned:
        audio.extend((None, lane) for lane in anonymous)
    video = {c["id"]: [] for c in cast}
    active, own = {}, {}
    boundaries = sorted(set(starting) | set(ending))
    for left, right in zip(boundaries, boundaries[1:]):
        for i in ending[left]:
            del active[i]
            own.pop(rows[i]["speakerId"], None)
        for i in starting[left]:
            active[i] = None
            own[rows[i]["speakerId"]] = i
        if not active:
            continue
        listener = next(iter(active))
        for actor, spans in video.items():
            i = own.get(actor, listener)
            if spans and spans[-1][1:] == (left, i):
                spans[-1] = (spans[-1][0], right, i)
            else:
                spans.append((left, right, i))
    return Placement(end, pauses, video, audio)
