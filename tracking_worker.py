"""Run the pinned upstream SUTrack RGB-D inference in its own Python environment."""

import json
import math
import sys
import traceback
from copy import copy
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import cv2
import numpy as np


MIN_TRACKING_SCORE = 0.2
MIN_VALID_DEPTH_RATIO = 0.5
DEPTH_FREEZE_FRAMES = 3
DEPTH_FREEZE_RGB_CHANGE = 8.0
DEPTH_RECOVERY_FRAMES = 3


class InferenceError(RuntimeError):
    pass


def load_tracker(repository: Path, checkpoint_path: Path, dataset_name: str = "depthtrack"):
    sys.path.insert(0, str(repository))
    clip_repository = repository.parent / "CLIP"
    if (clip_repository / "clip/__init__.py").is_file():
        sys.path.insert(0, str(clip_repository))
    import clip
    import torch
    from clip.model import build_model
    from lib.config.sutrack.config import cfg, update_config_from_file
    from lib.models.sutrack import encoder
    from lib.test.tracker.sutrack import SUTRACK

    if not torch.cuda.is_available():
        raise InferenceError("CUDA 不可用，请检查 NVIDIA 驱动和跟踪环境的 PyTorch。")

    config_path = repository / "experiments/sutrack/sutrack_t224.yaml"
    update_config_from_file(str(config_path))
    params = SimpleNamespace(
        cfg=cfg, checkpoint=str(checkpoint_path), debug=0,
        template_factor=cfg.TEST.TEMPLATE_FACTOR, template_size=cfg.TEST.TEMPLATE_SIZE,
        search_factor=cfg.TEST.SEARCH_FACTOR, search_size=cfg.TEST.SEARCH_SIZE,
    )
    checkpoint = torch.load(checkpoint_path, map_location="cpu", weights_only=True, mmap=True)
    prefix = "text_encoder.clip."
    clip_weights = {name.removeprefix(prefix): value for name, value in checkpoint["net"].items() if name.startswith(prefix)}
    if not clip_weights:
        raise InferenceError("SUTrack 权重缺少完整的文本编码器参数。")

    # The released full checkpoint already contains CLIP and the visual backbone.
    def checkpoint_clip(_name, device):
        model = build_model(clip_weights).to(device)
        return (model.float() if str(device) == "cpu" else model), None

    with (patch.object(clip, "load", checkpoint_clip),
          patch.object(encoder, "is_main_process", lambda: False),
          patch.object(torch, "load", return_value=checkpoint)):
        return SUTRACK(params, dataset_name)


def read_rgb(path: str):
    pixels = np.frombuffer(Path(path).read_bytes(), dtype=np.uint8)
    image = cv2.imdecode(pixels, cv2.IMREAD_COLOR)
    if image is None:
        raise ValueError("Unreadable RGB frame")
    return cv2.cvtColor(image, cv2.COLOR_BGR2RGB)


def read_depth(path: str | None, shape: tuple[int, int]):
    if not path:
        return None, "missing"
    try:
        pixels = np.frombuffer(Path(path).read_bytes(), dtype=np.uint8)
        depth = cv2.imdecode(pixels, cv2.IMREAD_UNCHANGED)
    except FileNotFoundError:
        return None, "missing"
    except (OSError, cv2.error):
        return None, "invalid"
    if depth is None or depth.dtype != np.uint16 or depth.shape != shape:
        return None, "invalid"
    return depth, None


def rgbd_image(rgb, depth):
    # Follow SUTrack's depth clipping and JET colormap on the decoded arrays.
    depth = depth.copy()
    depth[depth == 65535] = 0
    median = float(np.median(depth))
    if median == 0:
        # Valid target depth can remain when holes cover most of the full frame.
        valid = depth[depth > 0]
        median = float(np.median(valid)) if valid.size else 0.0
    cap = int(min(median * 3, 10000))
    np.minimum(depth, cap, out=depth)
    scaled = cv2.normalize(depth, None, 0, 255, cv2.NORM_MINMAX).astype(np.uint8)
    return cv2.merge((rgb, cv2.applyColorMap(scaled, cv2.COLORMAP_JET)))


def clipped_box(box, width: int, height: int) -> dict | None:
    x, y, w, h = map(float, box)
    if not all(map(math.isfinite, (x, y, w, h))):
        return None
    left, top = max(0.0, x), max(0.0, y)
    right, bottom = min(float(width), x + w), min(float(height), y + h)
    return dict(x=left, y=top, width=right-left, height=bottom-top) if right > left and bottom > top else None


class DepthGate:
    def __init__(self):
        self.reference_depth = None
        self.reference_rgb = None
        self.repeat_frames = 0
        self.frozen = False
        self.good_frames = DEPTH_RECOVERY_FRAMES

    def assess(self, depth, error, rgb, target_box):
        if error is not None:
            self.reference_depth = None
            self.reference_rgb = None
            self.good_frames = 0
            return error, None

        x, y, width, height = target_box
        region = np.s_[max(0, math.floor(y)):math.ceil(y + height),
                       max(0, math.floor(x)):math.ceil(x + width)]
        target_depth = depth[region]
        valid = (target_depth > 0) & (target_depth < 65535)
        ratio = float(valid.mean()) if valid.size else 0.0

        if np.array_equal(depth, self.reference_depth):
            self.repeat_frames += 1
            if self.repeat_frames >= DEPTH_FREEZE_FRAMES and valid.size and not self.frozen:
                change = cv2.absdiff(rgb[region], self.reference_rgb[region]).mean()
                self.frozen = change >= DEPTH_FREEZE_RGB_CHANGE
        else:
            self.reference_depth = depth
            self.reference_rgb = rgb
            self.repeat_frames = 1
            self.frozen = False

        if ratio < MIN_VALID_DEPTH_RATIO:
            self.good_frames = 0
            return "low_validity", ratio
        if self.frozen:
            self.good_frames = 0
            return "frozen", ratio
        self.good_frames = min(self.good_frames + 1, DEPTH_RECOVERY_FRAMES)
        return ("ok" if self.good_frames == DEPTH_RECOVERY_FRAMES else "recovering"), ratio


def predict(tracker, image):
    prediction = tracker.track(image)
    score = float(prediction["best_score"].item())
    confidence = min(1.0, max(0.0, score)) if math.isfinite(score) else 0.0
    return prediction["target_bbox"], confidence


class AdaptiveDepthTracker:
    def __init__(self, tracker, initial_box):
        # The pinned T224 RGB and RGB-D profiles share inference settings and weights.
        # Initialization gives each branch its own template and search state.
        self.rgbd = tracker
        self.rgb = copy(tracker)
        self.depth_initialized = False
        self.trusted_box = list(initial_box)
        self.gate = DepthGate()

    def step(self, rgb, depth_path, first):
        height, width = rgb.shape[:2]
        depth, error = read_depth(depth_path, (height, width))
        status, ratio = self.gate.assess(depth, error, rgb, self.trusted_box)
        use_depth = status == "ok" and (first or self.depth_initialized)
        confidence = None

        if first:
            self.rgb.initialize(rgb, {"init_bbox": self.trusted_box})
            if use_depth:
                self.rgbd.initialize(rgbd_image(rgb, depth), {"init_bbox": self.trusted_box})
                self.depth_initialized = True
            coordinates = clipped_box(self.trusted_box, width, height)
        else:
            tracker = self.rgbd if use_depth else self.rgb
            tracker.state = self.trusted_box
            box, confidence = predict(tracker, rgbd_image(rgb, depth) if use_depth else rgb)
            coordinates = clipped_box(box, width, height)
            if coordinates is not None and confidence >= MIN_TRACKING_SCORE:
                self.trusted_box = [coordinates[key] for key in ("x", "y", "width", "height")]
                if status == "ok" and not self.depth_initialized:
                    self.rgbd.initialize(rgbd_image(rgb, depth), {"init_bbox": self.trusted_box})
                    self.depth_initialized = True

        return coordinates, confidence, {
            "tracking_mode": "rgbd" if use_depth else "rgb_fallback",
            "depth_status": "recovering" if status == "ok" and not use_depth else status,
            "depth_valid_ratio": ratio,
        }


def run_job(directory: Path) -> None:
    manifest = json.loads((directory / "input.json").read_text(encoding="utf-8"))
    repository = Path.cwd()
    rgb_only = manifest.get("modality", "rgbd") == "rgb"
    description = manifest.get("description")
    profile = "tnl2k" if description else "lasot" if rgb_only else "depthtrack"
    tracker = load_tracker(repository, Path(manifest["checkpoint"]), profile)
    if description and not (rgb_only and tracker.use_nlp and tracker.multi_modal_language):
        raise InferenceError("当前 SUTrack 配置无法启用 RGB 与语言跟踪。")
    initial_box = manifest["initial_box"]
    adaptive = None if rgb_only else AdaptiveDepthTracker(tracker, initial_box)

    import torch

    with (directory / "frames.jsonl").open("w", encoding="utf-8") as output, torch.inference_mode():
        for index, frame in enumerate(manifest["frames"]):
            try:
                rgb = read_rgb(frame["rgb"])
            except (OSError, ValueError, cv2.error) as error:
                raise InferenceError(f"第 {frame['frame_index']} 帧的 RGB 图像无法读取。") from error
            if adaptive is not None:
                coordinates, confidence, telemetry = adaptive.step(rgb, frame.get("depth"), index == 0)
            else:
                telemetry = {"tracking_mode": "rgbl" if description else "rgb"}
                if index == 0:
                    box, confidence = initial_box, None
                    try:
                        tracker.initialize(rgb, {"init_bbox": box, "init_nlp": description})
                    except RuntimeError as error:
                        if description and "too long for context length" in str(error):
                            raise InferenceError("目标描述太长，请缩短为一句话后重新运行。") from None
                        raise
                else:
                    box, confidence = predict(tracker, rgb)
                coordinates = clipped_box(box, rgb.shape[1], rgb.shape[0])
            result = {
                "frame_index": frame["frame_index"], "source_frame": frame["source_frame"],
                "timestamp_ms": frame["timestamp_ms"], "box": coordinates, "confidence": confidence,
                "lost": coordinates is None or (confidence is not None and confidence < MIN_TRACKING_SCORE),
                **telemetry,
            }
            output.write(json.dumps(result, allow_nan=False) + "\n")
            output.flush()


if __name__ == "__main__":
    job_directory = Path(sys.argv[1])
    try:
        run_job(job_directory)
    except Exception as error:
        traceback.print_exc()
        if isinstance(error, InferenceError):
            message = str(error)
        elif "out of memory" in str(error).lower():
            message = "GPU 显存不足，请关闭其他占用显存的程序后重试。"
        else:
            message = "SUTrack 推理失败，请检查本机推理日志。"
        (job_directory / "error.txt").write_text(message, encoding="utf-8")
        raise SystemExit(1) from None
