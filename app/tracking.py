"""Local RGBD1K catalog, synchronized preview, and SUTrack jobs."""

import asyncio
import io
import json
import logging
import os
import re
import subprocess
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime
from functools import lru_cache
from pathlib import Path
from threading import Lock, RLock
from time import monotonic
from typing import Annotated, Literal
from uuid import uuid4
from zipfile import is_zipfile

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, FiniteFloat, StringConstraints

from . import db
from .rgbd1k import RGBD1KCatalog, RGBD1KSequence
from .tracking_uploads import TrackingUploads, UploadSequence

router = APIRouter(prefix="/api/tracking", tags=["tracking"])
logger = logging.getLogger(__name__)
MODEL_NAME = "SUTrack-T224"
JOB_ID = re.compile(r"[0-9a-f]{32}")
TrackingModality = Literal["rgbd", "rgb"]
Sequence = RGBD1KSequence | UploadSequence
TargetDescription = Annotated[str, StringConstraints(strip_whitespace=True, max_length=160)]
DECODER_READY = b"video-decoder-ready"
RUNTIME_CHECK = """
import sys
from pathlib import Path

try:
    import cv2
except Exception:
    import traceback
    traceback.print_exc()
    sys.exit(2)

if cv2.videoio_registry.hasBackend(cv2.CAP_FFMPEG):
    print('video-decoder-ready', flush=True)

if sys.argv[1] == 'model':
    repository = Path.cwd()
    sys.path.insert(0, str(repository))
    clip_repository = repository.parent / 'CLIP'
    if (clip_repository / 'clip/__init__.py').is_file():
        sys.path.insert(0, str(clip_repository))
    import torch
    if not torch.cuda.is_available():
        sys.exit(3)
    from clip.model import build_model
    from lib.config.sutrack.config import cfg, update_config_from_file
    from lib.models.sutrack import encoder
    from lib.test.tracker.sutrack import SUTRACK
"""


class BoundingBox(BaseModel):
    """Pixel coordinates in the original RGB frame, in xywh format."""

    x: FiniteFloat = Field(ge=0)
    y: FiniteFloat = Field(ge=0)
    width: FiniteFloat = Field(gt=0)
    height: FiniteFloat = Field(gt=0)


class TrackingSequence(BaseModel):
    id: str
    name: str
    frame_count: int
    fps: float
    width: int
    height: int
    initial_box: BoundingBox | None = None
    modality: TrackingModality
    source: Literal["rgbd1k", "upload"]


class TrackingJobRequest(BaseModel):
    sequence_id: str = Field(min_length=1, max_length=120)
    initial_box: BoundingBox
    start_frame: int = Field(default=1, ge=1)
    max_frames: int = Field(default=120, ge=1, le=2000)
    description: TargetDescription | None = None


class TrackingFrame(BaseModel):
    frame_index: int = Field(ge=1)
    timestamp_ms: float = Field(ge=0)
    source_frame: int = Field(ge=1)
    box: BoundingBox | None = None
    lost: bool
    confidence: float | None = Field(default=None, ge=0, le=1)
    tracking_mode: Literal["rgbd", "rgb_fallback", "rgb", "rgbl"] | None = None
    depth_status: Literal["ok", "missing", "invalid", "low_validity", "frozen", "recovering"] | None = None
    depth_valid_ratio: float | None = Field(default=None, ge=0, le=1)


class TrackingJob(BaseModel):
    id: str
    sequence_id: str
    status: Literal["queued", "running", "completed", "failed"]
    model_version: str = MODEL_NAME
    modality: TrackingModality = "rgbd"
    description: str | None = None
    start_frame: int
    frame_count: int
    processed_frames: int = 0
    created_at: datetime
    error: str | None = None


class TrackingStatus(BaseModel):
    enabled: bool
    dataset_ready: bool
    upload_enabled: bool
    language_enabled: bool
    backend: str = MODEL_NAME
    dataset: str = "RGBD1K"
    message: str
    capabilities: list[str]


def configured_path(name: str, default: Path) -> Path:
    value = os.environ.get(name, "").strip()
    return (db.BACKEND_DIR / (Path(value).expanduser() if value else default)).resolve()


def worker_environment() -> dict[str, str]:
    return {name: value for name, value in os.environ.items()
            if name.upper() not in {"LLM_API_KEY", "QWEATHER_API_KEY", "OPENAI_API_KEY"}}


@dataclass(frozen=True)
class RuntimeReadiness:
    model_error: str | None = None
    upload_error: str | None = None


@dataclass(frozen=True)
class ModelFiles:
    python: Path
    repository: Path
    checkpoint: Path

    def check(self) -> RuntimeReadiness:
        if not self.python.is_file():
            message = "未找到跟踪 Python，请检查 RGBD_TRACKING_PYTHON 或项目的独立推理环境。"
            return RuntimeReadiness(message, message)
        files_error = None
        if not (self.repository / "experiments/sutrack/sutrack_t224.yaml").is_file():
            files_error = "未找到 SUTrack T224 配置，请检查 SUTrack 源码目录。"
        elif not self.checkpoint.is_file() or not is_zipfile(self.checkpoint):
            files_error = "SUTrack 权重缺失或无法读取，请检查权重文件。"

        model_error = files_error
        try:
            probe = subprocess.run(
                [str(self.python), "-I", "-B", "-c", RUNTIME_CHECK, "video" if files_error else "model"],
                cwd=self.repository if self.repository.is_dir() else db.BACKEND_DIR,
                env=worker_environment(), stdin=subprocess.DEVNULL, capture_output=True, timeout=15,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except OSError:
            logger.exception("Unable to start tracking runtime check")
            message = "无法启动跟踪 Python，请检查独立推理环境。"
            return RuntimeReadiness(message, message)
        except subprocess.TimeoutExpired as error:
            message = "跟踪环境检查超时，请检查推理依赖或稍后重试。"
            upload_ready = DECODER_READY in (error.stdout or b"").splitlines()
            return RuntimeReadiness(message, None if upload_ready else message)

        if probe.returncode == 2:
            logger.warning("Unable to import OpenCV in tracking runtime: %s", probe.stderr[-3000:].decode(errors="replace"))
            message = "跟踪 Python 无法加载 OpenCV，请使用已安装跟踪依赖的独立推理环境。"
            return RuntimeReadiness(message, message)
        if probe.returncode == 3:
            model_error = "CUDA 不可用，请检查 NVIDIA 驱动和跟踪环境的 PyTorch。"
        elif probe.returncode:
            logger.warning("Unable to load tracking runtime: %s", probe.stderr[-3000:].decode(errors="replace"))
            model_error = "跟踪依赖加载失败，请检查 PyTorch、CLIP 和 SUTrack 环境。"
        upload_error = None if DECODER_READY in probe.stdout.splitlines() else "OpenCV 视频解码后端不可用，请检查跟踪环境的 FFmpeg 支持。"
        return RuntimeReadiness(model_error, upload_error)


def sequence_record(sequence: Sequence) -> TrackingSequence:
    initial = sequence.initial_box
    uploaded = isinstance(sequence, UploadSequence)
    return TrackingSequence(
        id=sequence.id, name=sequence.name, frame_count=sequence.frame_count, fps=sequence.fps,
        width=sequence.width, height=sequence.height,
        initial_box=BoundingBox(x=initial[0], y=initial[1], width=initial[2], height=initial[3]) if initial else None,
        modality="rgb" if uploaded else "rgbd", source="upload" if uploaded else "rgbd1k",
    )


def completed_frames(directory: Path) -> list[TrackingFrame]:
    path = directory / "frames.jsonl"
    if not path.is_file():
        return []
    with path.open(encoding="utf-8") as stream:
        return [TrackingFrame.model_validate_json(line) for line in stream if line.endswith("\n")]


@lru_cache(maxsize=80)
def depth_preview(path: Path) -> bytes:
    from PIL import Image, ImageOps

    with Image.open(path) as depth:
        values = depth.convert("I")
        high = max(1, min(values.getextrema()[1], 10_000))
        scaled = values.point(lambda value: value * (255 / high)).convert("L")
    colored = ImageOps.colorize(
        ImageOps.autocontrast(scaled, cutoff=1, ignore=0), "#10233b", "#3de7dc", mid="#2854ab",
    )
    image = io.BytesIO()
    colored.save(image, "JPEG", quality=88)
    return image.getvalue()


class LocalTrackingProvider:
    def __init__(self, catalog: RGBD1KCatalog, model: ModelFiles, jobs: Path):
        self.catalog = catalog
        self.model = model
        self.jobs = jobs
        self.uploads = TrackingUploads(jobs.parent / "tracking-uploads", model.python)
        self._lock = RLock()
        self._runtime_lock = Lock()
        self._readiness: RuntimeReadiness | None = None
        self._readiness_expires_at = 0.0
        self._active: set[str] = set()
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="rgbd")

    def readiness(self) -> RuntimeReadiness:
        with self._runtime_lock:
            if self._readiness is None or monotonic() >= self._readiness_expires_at:
                self._readiness = self.model.check()
                self._readiness_expires_at = monotonic() + 30
            return self._readiness

    def status(self) -> TrackingStatus:
        dataset_ready = bool(self.catalog.list_sequences())
        readiness = self.readiness()
        model_ready = readiness.model_error is None
        upload_enabled = readiness.upload_error is None
        if readiness.model_error:
            message = readiness.model_error
        elif readiness.upload_error:
            message = readiness.upload_error
        elif not dataset_ready:
            message = "可以上传普通视频进行 RGB 跟踪。已配置的目录中暂无 RGBD1K 动物序列。"
        else:
            message = "选择动物序列或上传视频，在预览画面中框选目标即可开始跟踪。"
        return TrackingStatus(
            enabled=model_ready, dataset_ready=dataset_ready, upload_enabled=upload_enabled,
            language_enabled=model_ready, message=message,
            capabilities=["动物序列 RGB 与深度同步回放", "普通视频上传与 RGB 跟踪", "自然语言辅助跟踪", "保存逐帧结果"],
        )

    def list_sequences(self) -> tuple[Sequence, ...]:
        return (*self.catalog.list_sequences(), *self.uploads.list_sequences())

    def find_sequence(self, sequence_id: str) -> Sequence:
        sequence = self.catalog.get_sequence(sequence_id) or self.uploads.get_sequence(sequence_id)
        if sequence is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "未找到该动物序列。")
        return sequence

    def _save(self, job: TrackingJob) -> None:
        with self._lock:
            directory = self.jobs / job.id
            temporary = directory / "job.json.tmp"
            temporary.write_text(job.model_dump_json(), encoding="utf-8")
            temporary.replace(directory / "job.json")

    def get_job(self, job_id: str) -> TrackingJob | None:
        if not JOB_ID.fullmatch(job_id):
            return None
        directory = self.jobs / job_id
        with self._lock:
            path = directory / "job.json"
            if not path.is_file():
                return None
            result = TrackingJob.model_validate_json(path.read_text(encoding="utf-8"))
            started_here = job_id in self._active
        if result.status in {"queued", "running"}:
            result.processed_frames = len(completed_frames(directory))
            if not started_here:
                if result.processed_frames == result.frame_count:
                    result.status = "completed"
                else:
                    result.status = "failed"
                    result.error = "服务退出前任务未完成，请重新运行。"
        return result

    def list_jobs(self) -> list[TrackingJob]:
        if not self.jobs.is_dir():
            return []
        directories = sorted(
            (item for item in self.jobs.iterdir() if item.is_dir() and (item / "job.json").is_file()),
            key=lambda item: (item / "job.json").stat().st_mtime, reverse=True,
        )
        return [job for item in directories[:20] if (job := self.get_job(item.name)) is not None]

    def _run(self, job: TrackingJob) -> None:
        directory = self.jobs / job.id
        try:
            job.status = "running"
            self._save(job)
            with (directory / "worker.log").open("w", encoding="utf-8") as log:
                result = subprocess.run(
                    [str(self.model.python), "-I", "-B", str(db.BACKEND_DIR / "tracking_worker.py"), str(directory)],
                    cwd=self.model.repository, env=worker_environment(), stdout=log, stderr=subprocess.STDOUT, timeout=1800,
                    creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
                )
            job.processed_frames = len(completed_frames(directory))
            if result.returncode == 0 and job.processed_frames == job.frame_count:
                job.status = "completed"
            else:
                job.status = "failed"
                error_path = directory / "error.txt"
                job.error = error_path.read_text(encoding="utf-8").strip() if error_path.is_file() else "跟踪进程未能完成，请检查推理环境。"
        except subprocess.TimeoutExpired:
            job.status, job.error = "failed", "任务超过运行时限，请缩短帧范围后重试。"
        except Exception:
            logger.exception("Tracking job %s failed", job.id)
            job.status, job.error = "failed", "无法运行跟踪，请检查本机推理环境。"
        finally:
            with self._lock:
                self._active.discard(job.id)
                self._save(job)

    def start(self, request: TrackingJobRequest) -> TrackingJob:
        if model_error := self.readiness().model_error:
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, model_error)
        sequence = self.find_sequence(request.sequence_id)
        if request.start_frame > sequence.frame_count:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "起始帧超出序列范围。")
        box = request.initial_box
        if box.x + box.width > sequence.width or box.y + box.height > sequence.height:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "初始目标框须在原始画面内。")
        begin = request.start_frame - 1
        frames = sequence.frames[begin:begin + request.max_frames]
        description = request.description or None
        job = TrackingJob(
            id=uuid4().hex, sequence_id=sequence.id, status="queued", start_frame=request.start_frame,
            frame_count=len(frames), created_at=db.now(),
            modality="rgb" if description or isinstance(sequence, UploadSequence) else "rgbd",
            description=description,
        )
        manifest = {
            "checkpoint": str(self.model.checkpoint),
            "modality": job.modality,
            "description": description,
            "initial_box": [box.x, box.y, box.width, box.height],
            "frames": [
                {"frame_index": item.frame_index, "source_frame": item.source_frame, "timestamp_ms": item.timestamp_ms,
                 "rgb": str(item.color_path),
                 "depth": str(item.depth_path) if job.modality == "rgbd" and item.depth_path is not None else None}
                for item in frames
            ],
        }
        with self._lock:
            if len(self._active) >= 4:
                raise HTTPException(status.HTTP_409_CONFLICT, "跟踪任务已排满，请等待当前任务完成。")
            directory = self.jobs / job.id
            directory.mkdir(parents=True)
            (directory / "input.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
            self._save(job)
            self._active.add(job.id)
            self._executor.submit(self._run, job.model_copy())
        return job


@lru_cache(maxsize=1)
def get_provider() -> LocalTrackingProvider:
    runtime = Path("data/tracking-runtime")
    return LocalTrackingProvider(
        RGBD1KCatalog(configured_path("RGBD1K_ROOT", Path("data/RGBD1K"))),
        ModelFiles(
            configured_path("RGBD_TRACKING_PYTHON", runtime / ("venv/Scripts/python.exe" if os.name == "nt" else "venv/bin/python")),
            configured_path("RGBD_SUTRACK_REPO", runtime / "SUTrack"),
            configured_path("RGBD_SUTRACK_CHECKPOINT", runtime / "sutrack_t224.pth.tar"),
        ),
        db.BACKEND_DIR / "data/tracking-jobs",
    )


@router.get("/status", response_model=TrackingStatus)
def tracking_status(response: Response, provider: LocalTrackingProvider = Depends(get_provider)) -> TrackingStatus:
    response.headers["Cache-Control"] = "no-store"
    return provider.status()


@router.get("/sequences", response_model=list[TrackingSequence])
def tracking_sequences(provider: LocalTrackingProvider = Depends(get_provider)) -> list[TrackingSequence]:
    return [sequence_record(sequence) for sequence in provider.list_sequences()]


@router.post("/uploads", response_model=TrackingSequence, status_code=status.HTTP_201_CREATED)
async def upload_video(
    request: Request, filename: str = Query(min_length=1, max_length=255),
    provider: LocalTrackingProvider = Depends(get_provider),
) -> TrackingSequence:
    if upload_error := (await asyncio.to_thread(provider.readiness)).upload_error:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, upload_error)
    return sequence_record(await provider.uploads.receive(request, filename))


@router.get("/sequences/{sequence_id}/frames/{frame_index}/{modality}")
def tracking_preview(
    sequence_id: str, frame_index: int, modality: Literal["rgb", "depth"],
    provider: LocalTrackingProvider = Depends(get_provider),
    source_frame: Annotated[int | None, Query(ge=1)] = None,
) -> Response:
    sequence = provider.find_sequence(sequence_id)
    if source_frame is not None and isinstance(sequence, RGBD1KSequence):
        frame = sequence.get_source_frame(source_frame)
    else:
        frame = sequence.get_frame(frame_index if source_frame is None else source_frame)
    if frame is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "未找到该帧。")
    headers = {"Cache-Control": "private, max-age=3600"}
    if modality == "rgb":
        return FileResponse(frame.color_path, media_type="image/jpeg", headers=headers)
    if frame.depth_path is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "该帧没有深度图像。")
    try:
        preview = depth_preview(frame.depth_path)
    except OSError as error:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "该帧的深度图像无法读取。") from error
    return Response(preview, media_type="image/jpeg", headers=headers)


@router.get("/jobs", response_model=list[TrackingJob])
def tracking_jobs(response: Response, provider: LocalTrackingProvider = Depends(get_provider)) -> list[TrackingJob]:
    response.headers["Cache-Control"] = "no-store"
    return provider.list_jobs()


@router.post("/jobs", response_model=TrackingJob, status_code=status.HTTP_202_ACCEPTED)
def create_tracking_job(request: TrackingJobRequest, provider: LocalTrackingProvider = Depends(get_provider)) -> TrackingJob:
    return provider.start(request)


@router.get("/jobs/{job_id}", response_model=TrackingJob)
def tracking_job(job_id: str, response: Response, provider: LocalTrackingProvider = Depends(get_provider)) -> TrackingJob:
    response.headers["Cache-Control"] = "no-store"
    job = provider.get_job(job_id)
    if job is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "未找到该跟踪任务。")
    return job


@router.get("/jobs/{job_id}/frames", response_model=list[TrackingFrame])
def tracking_frames(job_id: str, response: Response, provider: LocalTrackingProvider = Depends(get_provider)) -> list[TrackingFrame]:
    response.headers["Cache-Control"] = "no-store"
    if provider.get_job(job_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "未找到该跟踪任务。")
    return completed_frames(provider.jobs / job_id)
