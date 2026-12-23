"""Decode one local video using the tracking environment's OpenCV runtime."""

import json
import math
import os
import sys
from pathlib import Path


MAX_SOURCE_PIXELS = 3840 * 2160
MAX_FRAME_BYTES = 2 * 1024 * 1024 * 1024


def decode(source: str, max_frames: int, max_side: int) -> int:
    os.environ["OPENCV_FFMPEG_CAPTURE_OPTIONS"] = "protocol_whitelist;file"
    try:
        import cv2
    except (ImportError, OSError):
        return 4

    capture = cv2.VideoCapture(source, cv2.CAP_FFMPEG)
    try:
        fps = capture.get(cv2.CAP_PROP_FPS)
        if not capture.isOpened() or not math.isfinite(fps) or not 0 < fps <= 1000:
            return 1
        pixels = capture.get(cv2.CAP_PROP_FRAME_WIDTH) * capture.get(cv2.CAP_PROP_FRAME_HEIGHT)
        if pixels > MAX_SOURCE_PIXELS:
            return 3

        folder = Path("color")
        folder.mkdir()
        timestamps = []
        frame_bytes = 0
        dimensions = None
        while True:
            ok, frame = capture.read()
            if not ok:
                break
            if len(timestamps) >= max_frames:
                return 2
            source_height, source_width = frame.shape[:2]
            if source_height * source_width > MAX_SOURCE_PIXELS:
                return 3
            if dimensions is None:
                dimensions = (source_width, source_height)
                scale = min(1.0, max_side / max(dimensions))
                width = max(1, round(source_width * scale))
                height = max(1, round(source_height * scale))
            elif dimensions != (source_width, source_height):
                return 1

            position = capture.get(cv2.CAP_PROP_POS_MSEC)
            if not timestamps:
                origin = position if math.isfinite(position) and position >= 0 else 0.0
                timestamp = 0.0
            else:
                relative = position - origin
                timestamp = relative if math.isfinite(relative) and relative > timestamps[-1] else timestamps[-1] + 1000 / fps

            if (width, height) != dimensions:
                frame = cv2.resize(frame, (width, height), interpolation=cv2.INTER_AREA)
            encoded, jpeg = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 88])
            if not encoded:
                return 1
            frame_bytes += jpeg.nbytes
            if frame_bytes > MAX_FRAME_BYTES:
                return 3
            (folder / f"{len(timestamps) + 1:08d}.jpg").write_bytes(jpeg.tobytes())
            timestamps.append(timestamp)

        if not timestamps:
            return 1
        metadata = dict(fps=fps, width=width, height=height, timestamps_ms=timestamps)
        Path("sequence.json").write_text(json.dumps(metadata, allow_nan=False), encoding="utf-8")
        return 0
    except cv2.error:
        return 1
    except OSError:
        return 5
    finally:
        capture.release()


if __name__ == "__main__":
    raise SystemExit(decode(sys.argv[1], int(sys.argv[2]), int(sys.argv[3])))
