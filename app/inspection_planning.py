from collections.abc import Mapping
from datetime import datetime, timedelta

from pydantic import BaseModel

from . import db
from .intelligence import (
    GRAPH,
    AgentStep,
    ExecutionContext,
    QueryPlan,
    RuleIntentProvider,
    Scope,
    SearchQuery,
    Source,
)


class InspectionPlan(BaseModel):
    title: str
    note: str
    assignee: str
    due_at: datetime
    steps: list[AgentStep]
    sources: list[Source]


async def generate_inspection_plan(
    alert: Mapping[str, str | None], *, source_task: Mapping[str, str | None] | None = None
) -> InspectionPlan:
    enclosure_id = alert["enclosure_id"]
    enclosure_name = alert["enclosure_name"]
    if not enclosure_id or not enclosure_name:
        raise ValueError("告警缺少馆舍信息。")

    scope = Scope(enclosures=(enclosure_id,))
    queries = [
        SearchQuery("animals", "馆舍动物档案和观察记录", scope, None),
        SearchQuery("weather", "馆舍环境温度和湿度记录", scope, None),
        SearchQuery("tasks", "馆舍饲养与巡检待办", scope, None),
    ]
    state = await GRAPH.ainvoke(
        {"plan": QueryPlan(queries), "session_id": alert["id"], "outcomes": []},
        context=ExecutionContext(RuleIntentProvider()),
    )
    outcomes = {item.step.agent_id: item for item in state["outcomes"]}
    result = state["result"]
    sources = {(item.type, item.id): item for item in result.sources}

    is_temperature = alert["type"] == "temperature"
    if is_temperature:
        title_suffix = "温度异常复查"
        deadline_offset = timedelta(hours=2)
        actions = ["在告警测点复测温湿度，记录读数、位置和时间。检查通风和温控设备，登记处置结果。"]
    else:
        title_suffix = "逾期任务复查"
        deadline_offset = timedelta(days=1)
        actions = ["核对原任务的执行和交接记录。尚未执行的任务需安排补做，已执行的任务需补录完成时间与结果。"]

    if outcomes["animals"].sources:
        actions.append("对照馆舍动物档案与现有观察记录，核查活动、精神和采食情况，补录本次观察。")
    if outcomes["tasks"].sources and is_temperature:
        actions.append("核对馆舍现有待办，安排复查时避免重复派工。")

    lines = [alert["detail"] or ""]
    environment = outcomes["weather"]
    if environment.sources:
        lines.append(environment.text.removeprefix("- "))
    lines.extend(actions)

    assignee = ""
    if source_task and source_task["id"] and source_task["id"] == alert["task_id"] and source_task["enclosure_id"] == enclosure_id:
        task_id = source_task["id"]
        assignee = source_task["assignee"] or ""
        source = Source(type="task", id=task_id, label=source_task["title"] or task_id, timestamp=source_task["due_at"])
        sources.pop((source.type, source.id), None)
        sources = {(source.type, source.id): source, **sources}

    return InspectionPlan(
        title=f"{enclosure_name[:120 - len(title_suffix)]}{title_suffix}",
        note="\n".join(filter(None, lines)),
        assignee=assignee,
        due_at=(db.now() + deadline_offset).replace(second=0, microsecond=0),
        steps=result.steps,
        sources=list(sources.values()),
    )
