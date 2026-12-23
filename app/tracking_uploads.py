"""Store local video uploads as indexed RGB sequences."""

import asyncio
import json
import logging
import math
import os
import re
import subprocess
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock
from typing import Literal
from uuid import uuid4

from anyio import open_file
from fastapi import HTTPException, Request
from starlette.requests import ClientDisconnect


logger = logging.getLogger(__name__)
MAX_UPLOAD_BYTES = 200 * 1024 * 1024
MAX_FRAMES = 6000
MAX_SIDE = 1280
VIDEO_EXTENSIONS = {".mp4", ".mov", ".avi", ".mkv", ".webm", ".m4v"}
UPLOAD_ID = re.compile(r"upload-[0-9a-f]{32}")
WORKER = Path(__file__).resolve().parents[1] / "tracking_video_worker.py"


@dataclass(frozen=True, slots=True)
class UploadFrame:
    frame_index: int
    source_frame: int
    timestamp_ms: float
    color_path: Path
    depth_path: None = None


@dataclass(frozen=True, slots=True)
class UploadSequence:
    id: str
    name: str
    fps: float
    width: int
    height: int
    frames: tuple[UploadFrame, ...]
    initial_box: None = None
    modality: Literal["rgb"] = "rgb"
    source: Literal["upload"] = "upload"

    @property
    def frame_count(self) -> int:
        return len(self.frames)

    def get_frame(self, frame_index: int) -> UploadFrame | None:
        if 1 <= frame_index <= self.frame_count:
            return self.frames[frame_index - 1]
        return None


def _video_name(filename: str) -> tuple[str, str]:
    filename = filename.strip()
    if (not filename or len(filename) > 180 or not filename.isprintable()
            or any(char in filename for char in '<>:"/\\|?*')):
        raise HTTPException(422, "请使用有效的视频文件名。")
    extension = Path(filename).suffix.lower()
    if extension not in VIDEO_EXTENSIONS:
        raise HTTPException(415, "支持 MP4、MOV、AVI、MKV、WebM 和 M4V 视频。")
    return filename, extension


def _matches_container(source: Path) -> bool:
    with source.open("rb") as file:
        header = file.read(16)
    if source.suffix == ".avi":
        return header[:4] == b"RIFF" and header[8:12] == b"AVI "
    if source.suffix in {".mkv", ".webm"}:
        return header.startswith(b"\x1a\x45\xdf\xa3")
    return header[4:8] in {b"ftyp", b"moov", b"mdat", b"wide", b"free", b"skip"}


@lru_cache(maxsize=32)
def _load_sequence(folder: Path, _metadata_mtime: int) -> UploadSequence:
    metadata = json.loads((folder / "sequence.json").read_text(encoding="utf-8"))
    name, _ = _video_name(metadata["name"])
    width, height, fps = metadata["width"], metadata["height"], float(metadata["fps"])
    timestamps = metadata["timestamps_ms"]
    if (type(width) is not int or type(height) is not int or not 1 <= width <= MAX_SIDE
            or not 1 <= height <= MAX_SIDE or not math.isfinite(fps) or not 0 < fps <= 1000
            or not isinstance(timestamps, list) or not 1 <= len(timestamps) <= MAX_FRAMES):
        raise ValueError("Invalid uploaded-sequence metadata")

    frames = []
    previous = -1.0
    directory = folder / "color"
    if directory.resolve(strict=True) != directory:
        raise ValueError("Unexpected color directory")
    with os.scandir(directory) as entries:
        filenames = {entry.name for entry in entries if entry.is_file(follow_symlinks=False)}
    for index, timestamp in enumerate(timestamps, start=1):
        timestamp = float(timestamp)
        filename = f"{index:08d}.jpg"
        if not math.isfinite(timestamp) or timestamp < 0 or timestamp <= previous or filename not in filenames:
            raise ValueError("Invalid uploaded frame")
        frames.append(UploadFrame(index, index, timestamp, directory / filename))
        previous = timestamp
    return UploadSequence(folder.name, name, fps, width, height, tuple(frames))


class TrackingUploads:
    def __init__(self, root: Path, python: Path):
        self.root = root.resolve()
        self.python = python.resolve()
        self._ingest = Lock()

    def list_sequences(self) -> tuple[UploadSequence, ...]:
        if not self.root.is_dir():
            return ()
        folders = sorted(
            (folder for folder in self.root.iterdir() if UPLOAD_ID.fullmatch(folder.name)),
            key=lambda folder: folder.lstat().st_mtime_ns, reverse=True,
        )
        return tuple(sequence for folder in folders if (sequence := self.get_sequence(folder.name)) is not None)

    def get_sequence(self, sequence_id: str) -> UploadSequence | None:
        if not UPLOAD_ID.fullmatch(sequence_id):
            return None
        folder = self.root / sequence_id
        path = folder / "sequence.json"
        try:
            if (not path.is_file() or folder.resolve(strict=True) != folder
                    or path.resolve(strict=True) != path):
                return None
            return _load_sequence(folder, path.stat().st_mtime_ns)
        except (OSError, ValueError, TypeError, KeyError, HTTPException):
            logger.warning("Unreadable metadata for uploaded sequence %s", sequence_id)
            return None

    def _decode(self, folder: Path, source: Path) -> None:
        environment = {name: value for name, value in os.environ.items()
                       if name.upper() not in {"LLM_API_KEY", "QWEATHER_API_KEY", "OPENAI_API_KEY"}}
        try:
            result = subprocess.run(
                [str(self.python), "-I", "-B", str(WORKER), source.name, str(MAX_FRAMES), str(MAX_SIDE)],
                cwd=folder, env=environment, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                timeout=300, check=False, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except subprocess.TimeoutExpired:
            raise HTTPException(422, "视频解析超时，请换一段较短的视频。") from None
        except OSError:
            logger.exception("Unable to start local video decoder")
            raise HTTPException(503, "本地视频解析环境暂不可用。") from None
        if result.returncode == 2:
            raise HTTPException(413, "视频超过 6000 帧，请裁剪后再上传。")
        if result.returncode == 3:
            raise HTTPException(413, "视频分辨率过高，或解码后超过存储上限。")
        if result.returncode == 4:
            raise HTTPException(503, "本地视频解析环境尚未就绪。")
        if result.returncode == 5:
            raise HTTPException(500, "保存视频失败，请检查本机存储后重试。")
        if result.returncode:
            raise HTTPException(422, "无法完整解析视频，请检查文件或转为 MP4 后上传。")

    async def receive(self, request: Request, filename: str) -> UploadSequence:
        filename, suffix = _video_name(filename)
        if not self.python.is_file():
            raise HTTPException(503, "本地视频解析环境尚未就绪。")
        length = request.headers.get("content-length")
        if length and length.isdecimal() and int(length) > MAX_UPLOAD_BYTES:
            raise HTTPException(413, "视频大小不能超过 200 MiB。")
        if not self._ingest.acquire(blocking=False):
            raise HTTPException(409, "另一个视频正在解析，请稍后重试。")

        try:
            self.root.mkdir(parents=True, exist_ok=True)
            with TemporaryDirectory(prefix=".incoming-", dir=self.root) as temporary:
                stage = Path(temporary)
                source = stage / ("source" + suffix)
                size = 0
                async with await open_file(source, "wb") as file:
                    async for chunk in request.stream():
                        size += len(chunk)
                        if size > MAX_UPLOAD_BYTES:
                            raise HTTPException(413, "视频大小不能超过 200 MiB。")
                        await file.write(chunk)
                if not size:
                    raise HTTPException(422, "视频文件为空。")
                if not _matches_container(source):
                    raise HTTPException(422, "视频内容与文件格式不符。")

                decode = asyncio.create_task(asyncio.to_thread(self._decode, stage, source))
                try:
                    await asyncio.shield(decode)
                except asyncio.CancelledError:
                    await asyncio.gather(decode, return_exceptions=True)
                    raise

                metadata_path = stage / "sequence.json"
                metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
                metadata["name"] = filename
                metadata_path.write_text(json.dumps(metadata, ensure_ascii=False), encoding="utf-8")
                source.unlink()
                sequence_id = f"upload-{uuid4().hex}"
                stage.rename(self.root / sequence_id)
            sequence = self.get_sequence(sequence_id)
            if sequence is None:
                raise HTTPException(500, "无法读取刚解析的视频序列。")
            return sequence
        except ClientDisconnect:
            raise HTTPException(400, "视频上传中断，请重试。") from None
        except (OSError, ValueError, TypeError, KeyError):
            logger.exception("Unable to store a local video upload")
            raise HTTPException(500, "保存视频失败，请检查本机存储后重试。") from None
        finally:
            self._ingest.release()
