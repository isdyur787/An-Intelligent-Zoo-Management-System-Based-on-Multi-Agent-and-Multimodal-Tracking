import { ArrowRightOutlined, CheckCircleOutlined, ClockCircleOutlined, FileTextOutlined, WarningOutlined } from '@ant-design/icons'
import { Alert, Button, Input, Modal, Spin } from 'antd'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { api, type Evidence, type InspectionPlan, type Task, type ZooAlert } from '../api'
import { formatDate, formatTime } from '../format'

export type InspectionFields = Pick<Task, 'title' | 'assignee' | 'due_at' | 'note'>

const planDeadline = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function editableDeadline(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : planDeadline.format(date).replace(' ', 'T')
}

function sourcePath(source: Evidence) {
  const id = encodeURIComponent(source.id)
  const destinations: Record<string, string> = {
    animal: `/animals?animal=${id}`,
    observation: `/animals?observation=${id}`,
    enclosure: `/map?enclosure=${id}`,
    task: `/tasks?task=${id}`,
    weather: '/environment',
  }
  return destinations[source.type]
}

function InspectionEvidence({ plan }: { plan: InspectionPlan }) {
  return (
    <aside className="inspection-evidence" aria-label="巡检依据">
      <h3>巡检依据</h3>
      <ul className="inspection-steps" aria-label="智能体协作">
        {plan.steps.map((step) => {
          const Icon = step.status === 'completed' ? CheckCircleOutlined : step.status === 'error' ? WarningOutlined : ClockCircleOutlined
          return <li key={step.agent_id}>
            <Icon className={`inspection-step-${step.status}`} />
            <div><strong>{step.name}</strong>{step.summary && <p>{step.summary}</p>}</div>
          </li>
        })}
      </ul>
      <details className="inspection-sources" open>
        <summary>引用记录 <span>{plan.sources.length}</span></summary>
        {plan.sources.length > 0 ? <ul>{plan.sources.map((source) => {
          const destination = sourcePath(source)
          return <li key={`${source.type}:${source.id}`}>
            {destination ? <Link to={destination} target="_blank" rel="noopener noreferrer">{source.label}<ArrowRightOutlined /></Link> : <span>{source.label}</span>}
            {source.timestamp && <time dateTime={source.timestamp}>{formatTime(source.timestamp, true)}</time>}
          </li>
        })}</ul> : <p>暂无可引用的记录。</p>}
      </details>
    </aside>
  )
}

function LinkedInspection({ task }: { task: Task }) {
  const completed = task.status === 'completed'
  return (
    <section className="inspection-linked" aria-label="关联巡检任务">
      <div className="inspection-linked-heading">
        <h3><FileTextOutlined /> 关联巡检任务</h3>
        <span className={`alerts-status ${completed ? 'alerts-resolved' : 'alerts-open'}`}><i aria-hidden="true" />{completed ? '已完成' : '待完成'}</span>
      </div>
      <strong className="inspection-linked-title">{task.title}</strong>
      <dl className="inspection-linked-meta">
        <div><dt>负责人</dt><dd>{task.assignee}</dd></div>
        <div><dt>截止时间</dt><dd><time dateTime={task.due_at}>{formatDate(task.due_at)} {formatTime(task.due_at)}</time></dd></div>
        {task.completed_at && <div><dt>完成时间</dt><dd><time dateTime={task.completed_at}>{formatDate(task.completed_at)} {formatTime(task.completed_at)}</time></dd></div>}
        {task.completion_note && <div><dt>巡检结果</dt><dd className="inspection-result">{task.completion_note}</dd></div>}
      </dl>
      <Link to={`/tasks?task=${encodeURIComponent(task.id)}`} state={{ fromAlert: true }}>查看巡检任务 <ArrowRightOutlined /></Link>
    </section>
  )
}

export default function InspectionDispatch({ alert, busy, onCreate }: {
  alert: ZooAlert
  busy: boolean
  onCreate: (fields: InspectionFields) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [planning, setPlanning] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [plan, setPlan] = useState<InspectionPlan | null>(null)
  const [draft, setDraft] = useState<InspectionFields | null>(null)
  const [error, setError] = useState('')
  const planRequest = useRef<AbortController | null>(null)
  const submittingNow = useRef(false)
  const form = useRef<HTMLFormElement>(null)
  const eligible = alert.status !== 'resolved' && !alert.inspection_task

  useEffect(() => () => { planRequest.current?.abort() }, [])

  async function loadPlan() {
    if (planRequest.current) return
    const request = new AbortController()
    planRequest.current = request
    setPlan(null)
    setDraft(null)
    setError('')
    setPlanning(true)
    try {
      const suggested = await api<InspectionPlan>(`/api/alerts/${encodeURIComponent(alert.id)}/inspection-plan`, {
        method: 'POST', signal: request.signal,
      })
      if (request.signal.aborted) return
      setPlan(suggested)
      setDraft({ title: suggested.title, assignee: suggested.assignee, due_at: editableDeadline(suggested.due_at), note: suggested.note })
    } catch (cause) {
      if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : '巡检建议生成失败，请重试。')
    } finally {
      if (planRequest.current === request) {
        planRequest.current = null
        setPlanning(false)
      }
    }
  }

  function close() {
    if (submittingNow.current) return
    planRequest.current?.abort()
    planRequest.current = null
    setOpen(false)
    setPlan(null)
    setDraft(null)
    setError('')
    setPlanning(false)
  }

  function edit(field: keyof InspectionFields, value: string) {
    setDraft((current) => current && { ...current, [field]: value })
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || !eligible || busy || submittingNow.current) return
    const title = draft.title.trim()
    const assignee = draft.assignee.trim()
    const dueAt = new Date(`${draft.due_at}+08:00`)
    if (!title || !assignee || Number.isNaN(dueAt.getTime())) {
      setError('请填写有效的任务名称、负责人和截止时间。')
      return
    }
    if (dueAt.getTime() <= Date.now()) {
      setError('请选择晚于当前时间的截止时间。')
      return
    }
    submittingNow.current = true
    setSubmitting(true)
    setError('')
    try {
      await onCreate({ title, assignee, due_at: dueAt.toISOString(), note: draft.note.trim() })
      setOpen(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '创建巡检任务失败，请重试。')
    } finally {
      submittingNow.current = false
      setSubmitting(false)
    }
  }

  return (
    <>
      {alert.inspection_task ? <LinkedInspection task={alert.inspection_task} /> : eligible && (
        <div className="inspection-action">
          <Button icon={<FileTextOutlined />} disabled={busy} onClick={() => { setOpen(true); void loadPlan() }}>智能巡检派单</Button>
        </div>
      )}
      <Modal title="智能巡检派单" open={open} width={780} className="inspection-modal" okText="确认派单" cancelText="取消"
        onCancel={close} onOk={() => form.current?.requestSubmit()} confirmLoading={submitting} closable={!submitting} mask={{ closable: false }} keyboard={!submitting}
        cancelButtonProps={{ disabled: submitting }} okButtonProps={{ disabled: !draft || !eligible || busy }}>
        <p className="inspection-context"><span>{alert.enclosure_name}</span>{alert.title}</p>
        {planning && <div className="inspection-loading" role="status"><Spin />正在核查动物、环境和任务记录。</div>}
        {!eligible && <Alert type="warning" showIcon title={alert.inspection_task ? '这条告警已有巡检任务' : '告警已恢复'} />}
        {error && <Alert className="inspection-error" type="error" showIcon title={error}
          action={!draft && eligible ? <Button size="small" onClick={() => void loadPlan()}>重试</Button> : undefined} />}
        {plan && draft && <div className="inspection-plan-grid">
          <form ref={form} className="inspection-form" onSubmit={(event) => void submit(event)}>
            <h3>巡检任务</h3>
            <label htmlFor="inspection-title">任务名称</label>
            <Input id="inspection-title" required value={draft.title} maxLength={120} disabled={submitting || !eligible} onChange={(event) => edit('title', event.target.value)} />
            <label htmlFor="inspection-assignee">负责人</label>
            <Input id="inspection-assignee" required placeholder="填写负责人姓名" value={draft.assignee} maxLength={120} disabled={submitting || !eligible} onChange={(event) => edit('assignee', event.target.value)} />
            <label htmlFor="inspection-due-at">截止时间 <small>北京时间</small></label>
            <Input id="inspection-due-at" type="datetime-local" required value={draft.due_at} disabled={submitting || !eligible} onChange={(event) => edit('due_at', event.target.value)} />
            <label htmlFor="inspection-note">巡检说明</label>
            <Input.TextArea id="inspection-note" rows={6} value={draft.note} maxLength={2000} disabled={submitting || !eligible} onChange={(event) => edit('note', event.target.value)} />
          </form>
          <InspectionEvidence plan={plan} />
        </div>}
      </Modal>
    </>
  )
}
