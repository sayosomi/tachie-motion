"""Turn the existing WAV volume gate into display poses without retiming audio."""

from collections.abc import Iterable

CLOSED, HALF_OPEN, OPEN = 0, 1, 2
OPEN_REVISION = "half-open-v1"


def open_mouth_indices(gate: Iterable[bool], fps: int) -> tuple[int, ...]:
    """Keep silence closed and ease both edges inside each voiced interval."""
    edge = {24: 1, 30: 1, 60: 2}[fps]
    poses = [OPEN if active else CLOSED for active in gate]
    start = 0
    for end in range(len(poses) + 1):
        if end < len(poses) and poses[end] != CLOSED:
            continue
        # A very short sound reaches only the intermediate pose.
        for offset in range(min(edge, end - start)):
            poses[start + offset] = poses[end - 1 - offset] = HALF_OPEN
        start = end + 1
    return tuple(poses)
