"""Read the animal sequences in the local RGBD1K test catalog."""

import logging
import math
import os
import re
import struct
from bisect import bisect_left
from dataclasses import dataclass
from pathlib import Path


logger = logging.getLogger(__name__)

_ANIMALS = {"deer": "鹿", "monkey": "猴", "pigeon": "鸽子", "red_panda": "小熊猫", "tiger": "老虎"}
_ANNOTATED_NAMES = {"deer1": "白鹿", "tiger1": "白虎"}
_ANIMAL_ID = re.compile(r"(deer|monkey|pigeon|red_panda|tiger)([1-9][0-9]*)")
_COLOR_NAME = re.compile(r"([0-9]{8})\.jpg", re.IGNORECASE)
_DEPTH_NAME = re.compile(r"([0-9]{8})\.png", re.IGNORECASE)
_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"

Box = tuple[float, float, float, float]


@dataclass(frozen=True, slots=True)
class RGBD1KFrame:
    frame_index: int
    source_frame: int
    timestamp_ms: float
    color_path: Path
    depth_path: Path | None


@dataclass(frozen=True, slots=True)
class RGBD1KSequence:
    id: str
    name: str
    fps: float
    width: int
    height: int
    initial_box: Box | None
    frames: tuple[RGBD1KFrame, ...]

    @property
    def frame_count(self) -> int:
        return len(self.frames)

    def get_frame(self, frame_index: int) -> RGBD1KFrame | None:
        if 1 <= frame_index <= self.frame_count:
            return self.frames[frame_index - 1]
        return None

    def get_source_frame(self, source_frame: int) -> RGBD1KFrame | None:
        index = bisect_left(self.frames, source_frame, key=lambda frame: frame.source_frame)
        if index < self.frame_count and self.frames[index].source_frame == source_frame:
            return self.frames[index]
        return None


def _owned_path(path: Path) -> Path:
    """Reject linked files or subdirectories inside the trusted dataset root."""
    resolved = path.resolve(strict=True)
    if resolved != path:
        raise ValueError("RGBD1K entry redirects to another path")
    return resolved


def _read_text(path: Path, limit: int) -> str:
    with _owned_path(path).open(encoding="utf-8-sig") as file:
        text = file.read(limit + 1)
    if len(text) > limit:
        raise ValueError("RGBD1K metadata exceeds the expected size")
    return text


def _frame_paths(directory: Path, pattern: re.Pattern[str]) -> dict[int, Path]:
    frames = {}
    with os.scandir(_owned_path(directory)) as entries:
        for entry in entries:
            match = pattern.fullmatch(entry.name)
            if match and entry.is_file(follow_symlinks=False):
                number = int(match.group(1))
                if number > 0:
                    if number in frames:
                        raise ValueError("RGBD1K contains duplicate source frame numbers")
                    frames[number] = Path(entry.path)
    return frames


def _rgb_size(path: Path) -> tuple[int, int]:
    with _owned_path(path).open("rb") as image:
        if image.read(2) == b"\xff\xd8":
            while image.tell() < 1024 * 1024 and image.read(1) == b"\xff":
                marker = image.read(1)
                while marker == b"\xff":
                    marker = image.read(1)
                if not marker or marker in (b"\xda", b"\xd9"):
                    break
                size_bytes = image.read(2)
                if len(size_bytes) != 2:
                    break
                size = int.from_bytes(size_bytes, "big")
                if size < 2:
                    break
                code = marker[0]
                if 0xC0 <= code <= 0xCF and code not in (0xC4, 0xC8, 0xCC):
                    frame_header = image.read(5)
                    if size >= 8 and len(frame_header) == 5:
                        height, width = struct.unpack(">HH", frame_header[1:])
                        if width and height:
                            return width, height
                    break
                image.seek(size - 2, os.SEEK_CUR)
    raise ValueError("RGBD1K RGB frame dimensions could not be read")


def _depth_size(path: Path) -> tuple[int, int]:
    with _owned_path(path).open("rb") as image:
        header = image.read(26)
    if len(header) == 26 and header.startswith(_PNG_SIGNATURE) and header[12:16] == b"IHDR":
        width, height, depth, color = struct.unpack(">IIBB", header[16:26])
        if width and height and depth == 16 and color == 0:
            return width, height
    raise ValueError("RGBD1K depth frame must be a 16-bit grayscale PNG")


def _first_box(sequence: Path, frame: RGBD1KFrame, width: int, height: int) -> Box | None:
    with_file_name = sequence / "init_rect.txt"
    if with_file_name.is_file():
        with _owned_path(with_file_name).open(encoding="utf-8-sig") as file:
            name, *values = file.readline(512).strip().split(",")
        if name.strip() != frame.color_path.name:
            return None
    elif frame.source_frame == 1 and (sequence / "groundtruth_rect.txt").is_file():
        with _owned_path(sequence / "groundtruth_rect.txt").open(encoding="utf-8-sig") as file:
            values = file.readline(512).strip().split(",")
    else:
        return None
    try:
        x, y, box_width, box_height = map(float, values)
    except ValueError:
        return None
    if all(math.isfinite(value) for value in (x, y, box_width, box_height)) and (
        x >= 0 and y >= 0 and box_width > 0 and box_height > 0
        and x + box_width <= width and y + box_height <= height
    ):
        return x, y, box_width, box_height
    return None


class RGBD1KCatalog:
    def __init__(self, root: Path):
        self.root = root.resolve()
        self._sequences: dict[str, RGBD1KSequence] = {}
        if not self.root.is_dir():
            return
        manifest = self.root / "list.txt"
        try:
            if manifest.is_file():
                sequence_ids = _read_text(manifest, 131_072).splitlines()
            else:
                sequence_ids = sorted(path.name for path in self.root.iterdir())
        except (OSError, ValueError) as error:
            logger.warning("Unable to read the RGBD1K catalog (%s)", type(error).__name__)
            return
        for identifier in dict.fromkeys(item.strip() for item in sequence_ids):
            match = _ANIMAL_ID.fullmatch(identifier)
            if not match:
                continue
            animal, number = match.groups()
            name = _ANNOTATED_NAMES.get(identifier, _ANIMALS[animal])
            try:
                self._sequences[identifier] = self._load_sequence(identifier, f"{name} · 序列 {number}")
            except (OSError, ValueError) as error:
                logger.warning("Skipping an unusable RGBD1K sequence %s (%s)", identifier, type(error).__name__)

    def list_sequences(self) -> tuple[RGBD1KSequence, ...]:
        return tuple(self._sequences.values())

    def get_sequence(self, sequence_id: str) -> RGBD1KSequence | None:
        return self._sequences.get(sequence_id)

    def _load_sequence(self, identifier: str, name: str) -> RGBD1KSequence:
        directory = _owned_path(self.root / identifier)
        settings = dict(line.split("=", 1) for line in _read_text(directory / "sequence", 8192).splitlines() if "=" in line)
        fps = float(settings.get("fps", "nan"))
        if not math.isfinite(fps) or fps <= 0:
            raise ValueError("RGBD1K sequence has no valid frame rate")
        colors = _frame_paths(directory / "color", _COLOR_NAME)
        if not colors:
            raise ValueError("RGBD1K sequence has no RGB frames")
        try:
            depths = _frame_paths(directory / "depth", _DEPTH_NAME)
        except FileNotFoundError:
            depths = {}
        frames = tuple(
            RGBD1KFrame(index, number, (number - 1) * 1000 / fps, colors[number], depths.get(number))
            for index, number in enumerate(sorted(colors), start=1)
        )
        if not math.isfinite(frames[-1].timestamp_ms):
            raise ValueError("RGBD1K sequence timestamps could not be calculated")
        first = frames[0]
        width, height = _rgb_size(first.color_path)
        if depths:
            # Keep the RGB timeline available even when depth files are damaged or misaligned.
            for frame in frames:
                if frame.depth_path is not None:
                    try:
                        if _depth_size(frame.depth_path) == (width, height):
                            break
                    except (OSError, ValueError):
                        continue
            else:
                logger.warning("RGBD1K sequence %s has no aligned 16-bit depth frame", identifier)
        return RGBD1KSequence(identifier, name, fps, width, height, _first_box(directory, first, width, height), frames)
