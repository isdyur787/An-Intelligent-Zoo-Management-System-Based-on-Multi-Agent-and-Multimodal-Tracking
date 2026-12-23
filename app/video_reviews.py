"""Persist human-reviewed tracking segments and the inspections they support."""

import asyncio
from contextlib import closing
from datetime import timedelta
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status

from . import db, tracking
from .alerts import InspectionDispatch
from .inspection_planning import InspectionPlan
from .intelligence import GRAPH, ExecutionContext, QueryPlan, Scope, SearchQuery, execution_context
from .models import TaskCreate, VideoEvidence, VideoReview, VideoReviewCreate


router = APIRouter(prefix="/api/video-reviews", tags=["video reviews"])


def selected_evidence(request: VideoReviewCreate, provider: tracking.LocalTrackingProvider) -> VideoEvidence:
    job = provider.get_job(request.job_id)
    if job is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "未找到该跟踪任务。")
    if job.status != "completed":
        raise HTTPException(status.HTTP_409_CONFLICT, "跟踪完成后才能保存视频证据。")
    if request.start_frame < job.start_frame or request.end_frame >= job.start_frame + job.frame_count:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "所选片段超出跟踪结果范围。")
    frames = {frame.frame_index: frame for frame in tracking.completed_frames(provider.jobs / request.job_id)}
    if any(index not in frames for index in range(request.start_frame, request.end_frame + 1)):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "所选片段含没有跟踪结果的帧。")
    sequence = tracking.sequence_record(provider.find_sequence(job.sequence_id))
    start = frames[request.start_frame]
    end = frames[request.end_frame]
    if request.end_frame > sequence.frame_count or start.timestamp_ms > end.timestamp_ms:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "所选片段的帧或时间范围无效。")
    return VideoEvidence(
        review_id=request.request_id, job_id=request.job_id, sequence_id=sequence.id, sequence_name=sequence.name,
        start_frame=request.start_frame, end_frame=request.end_frame, start_ms=start.timestamp_ms, end_ms=end.timestamp_ms,
        captured_at=request.captured_at.astimezone(db.ZOO_TIMEZONE) if request.captured_at else None,
        is_demo=sequence.source == "rgbd1k",
    )


def check_saved_request(request: VideoReviewCreate, saved: dict) -> dict:
    evidence = VideoEvidence.model_validate(saved["evidence"])
    same_target = request.animal_id == saved["animal_id"] and (
        request.enclosure_id is None or request.enclosure_id == saved["enclosure_id"]
    )
    if not (same_target and request.job_id == evidence.job_id and request.start_frame == evidence.start_frame
            and request.end_frame == evidence.end_frame and request.captured_at == evidence.captured_at
            and request.reviewer == saved["reviewer"] and request.note == saved["note"]):
        raise HTTPException(status.HTTP_409_CONFLICT, "这次提交已经保存为另一条复核记录，请重新打开复核表单。")
    return saved


@router.get("", response_model=list[VideoReview])
def list_reviews(response: Response, job_id: Annotated[str, Query(pattern=r"^[0-9a-f]{32}$")]) -> list[dict]:
    response.headers["Cache-Control"] = "no-store"
    return db.list_video_reviews(job_id)


@router.post("", response_model=VideoReview, status_code=status.HTTP_201_CREATED)
def create_review(request: VideoReviewCreate, provider: tracking.LocalTrackingProvider = Depends(tracking.get_provider)) -> dict:
    if existing := db.get_video_review(str(request.request_id)):
        return check_saved_request(request, existing)
    evidence = selected_evidence(request, provider)
    try:
        saved = db.add_video_review(request, evidence)
    except LookupError as error:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(error)) from error
    return check_saved_request(request, saved)


@router.post("/{review_id}/inspection-plan", response_model=InspectionPlan)
async def inspection_plan(review_id: UUID, response: Response, context: ExecutionContext = Depends(execution_context)) -> InspectionPlan:
    response.headers["Cache-Control"] = "no-store"
    identifier = str(review_id)
    review = await asyncio.to_thread(db.get_video_review, identifier)
    if review is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "未找到该视频复核记录。")
    if review["inspection_task"]:
        raise HTTPException(status.HTTP_409_CONFLICT, "该视频复核已关联巡检任务。")

    animal_id = review["animal_id"]
    enclosure = Scope(enclosures=(review["enclosure_id"],))
    subject_scope = Scope(animals=(animal_id,)) if animal_id else enclosure
    queries = [
        SearchQuery("animals", "核对已确认的视频复核和相关动物观察", subject_scope, None, identifier),
        SearchQuery("weather", "匹配该视频片段时段的馆舍温湿度记录", enclosure, None, identifier),
        SearchQuery("tasks", "核对同馆舍的待办巡检任务", enclosure, None, identifier),
    ]
    state = await GRAPH.ainvoke({
        "plan": QueryPlan(queries), "session_id": identifier, "outcomes": [], "use_model_for_plan": True,
        "message": "根据已经人工确认的视频复核、同馆舍记录与待办巡检，拟定可执行的现场复查建议。"
                   "说明需核实的事项和已有待办，保留证据缺口。视频素材可能是演示；不要从跟踪结果推断健康或环境因果。",
    }, context=context)
    result = state["result"]
    outcomes = {outcome.step.agent_id: outcome for outcome in state["outcomes"]}
    evidence = review["evidence"]
    heading = f"已确认片段 {evidence['sequence_name']}，第 {evidence['start_frame']} 至 {evidence['end_frame']} 帧。"
    if evidence["is_demo"]:
        heading = f"演示任务。{heading}"
    if result.answer_mode == "llm":
        detail = result.answer
    else:
        detail = "\n".join([
            f"{review['reviewer']}的复核备注：{review['note'][:500]}",
            outcomes["weather"].text,
            "回放所选片段，核对目标和时间，再按人工备注到现场查看并记录结果。",
            "派单前核对该馆舍现有待办，避免重复复查。" if outcomes["tasks"].sources else "本次查询未找到同馆舍待办巡检。",
        ])
    subject = review["animal_name"] or review["enclosure_name"]
    prefix = "【演示】" if evidence["is_demo"] else ""
    suffix = "视频复查"
    return InspectionPlan(
        title=f"{prefix}{subject[:120 - len(prefix) - len(suffix)]}{suffix}", note=f"{heading}\n{detail}"[:2000], assignee="",
        due_at=(db.now() + timedelta(hours=2)).replace(second=0, microsecond=0), steps=result.steps, sources=result.sources,
    )


@router.post("/{review_id}/inspection-task", response_model=VideoReview)
def dispatch_inspection(review_id: UUID, request: InspectionDispatch) -> dict:
    identifier = str(review_id)
    with closing(db.connect()) as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        review = db.read_video_review(connection, identifier)
        if review is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "未找到该视频复核记录。")
        if review["inspection_task"]:
            return review
        due_at = request.due_at
        if due_at.tzinfo is None:
            due_at = due_at.replace(tzinfo=db.ZOO_TIMEZONE)
        if due_at <= db.now():
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "截止时间须晚于当前时间。")
        task = TaskCreate(title=request.title, kind="inspection", enclosure_id=review["enclosure_id"],
                          animal_id=review["animal_id"], due_at=due_at, assignee=request.assignee, note=request.note)
        try:
            task_id = db.insert_task(connection, task)
        except ValueError as error:
            raise HTTPException(status.HTTP_409_CONFLICT, str(error)) from error
        connection.execute("UPDATE video_reviews SET inspection_task_id = ? WHERE id = ?", (task_id, identifier))
        return db.read_video_review(connection, identifier)
