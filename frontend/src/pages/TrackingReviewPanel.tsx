import { FileTextOutlined } from '@ant-design/icons'
import { Alert, Button, Input, Modal, Spin, Tag } from 'antd'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ApiError, api, type Animal, type Enclosure, type InspectionPlan, type TrackingFrame, type TrackingSequence, type VideoEvidence, type VideoReview } from '../api'
import { formatDate, formatTime } from '../format'
import type { InspectionFields } from './InspectionDispatch'

const reviewEndpoint = '/api/video-reviews'
const shanghaiClock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function reviewError(cause: unknown) {
  return cause instanceof Error ? cause.message : '请求未完成，请重试。'
}

type ReviewFields = {
  start: string
  end: string
  targetKind: 'animal' | 'enclosure'
  targetId: string
  reviewer: string
  note: string
  capturedAt: string
}

type ReviewDraft = {
  scope: string
  fields: ReviewFields
  pending: { body: string; id: string } | null
}

function readDraft(key: string, scope: string, defaults: ReviewFields): ReviewDraft {
  try {
    const stored = JSON.parse(sessionStorage.getItem(key) ?? 'null') as Partial<ReviewDraft> | null
    const fields = stored?.fields
    if (fields && (fields.targetKind === 'animal' || fields.targetKind === 'enclosure') &&
      (Object.keys(defaults) as (keyof ReviewFields)[]).every((field) => typeof fields[field] === 'string')) {
      const pending = stored.pending
      return {
        scope,
        fields: stored.scope === scope ? fields : { ...fields, start: defaults.start, end: defaults.end },
        pending: typeof pending?.body === 'string' && typeof pending.id === 'string' ? pending : null,
      }
    }
  } catch { /* The form remains usable when session storage is unavailable. */ }
  return { scope, fields: defaults, pending: null }
}

function writeDraft(key: string, draft: ReviewDraft) {
  try { sessionStorage.setItem(key, JSON.stringify(draft)) } catch { /* Keep the current form in memory. */ }
}

function reviewPayload(jobId: string, fields: ReviewFields) {
  return {
    job_id: jobId, start_frame: Number(fields.start), end_frame: Number(fields.end || fields.start),
    ...(fields.targetKind === 'animal' ? { animal_id: fields.targetId } : { enclosure_id: fields.targetId }),
    reviewer: fields.reviewer.trim(), note: fields.note.trim(),
    captured_at: fields.capturedAt ? `${fields.capturedAt}+08:00` : undefined,
  }
}

function missingReviewEndpoint(cause: unknown, listing = false) {
  return cause instanceof ApiError && (cause.status === 405 || (cause.status === 404 &&
    (listing || ['接口不存在', 'Not Found', '请求失败（404）'].includes(cause.message))))
}

function editableTime(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : shanghaiClock.format(date).replace(' ', 'T')
}

function frameLabel(start: number, end: number) {
  return start === end ? `第 ${start} 帧` : `第 ${start}–${end} 帧`
}

function evidencePath(evidence: VideoEvidence) {
  const params = new URLSearchParams({
    job: evidence.job_id, frame: String(evidence.start_frame), end: String(evidence.end_frame),
  })
  return `/tracking?${params}`
}

function DispatchDialog({ review, onCancel, onSaved }: {
  review: VideoReview
  onCancel: () => void
  onSaved: (review: VideoReview) => void
}) {
  const [draft, setDraft] = useState<InspectionFields>(() => ({
    title: `${review.animal_name || review.enclosure_name}视频复核巡检`, assignee: '', due_at: '', note: review.note,
  }))
  const [plan, setPlan] = useState<InspectionPlan>()
  const [pending, setPending] = useState<'plan' | 'dispatch'>()
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)
  const form = useRef<HTMLFormElement>(null)
  const path = `${reviewEndpoint}/${encodeURIComponent(review.id)}`

  useEffect(() => () => request.current?.abort(), [])

  async function loadPlan() {
    if (request.current) return
    const abort = new AbortController()
    request.current = abort
    setPending('plan')
    setError('')
    try {
      const next = await api<InspectionPlan>(path + '/inspection-plan', { method: 'POST', signal: abort.signal })
      if (abort.signal.aborted) return
      setPlan(next)
      setDraft({ title: next.title, assignee: next.assignee, due_at: editableTime(next.due_at), note: next.note })
    } catch (cause) {
      if (!abort.signal.aborted) setError(reviewError(cause))
    } finally {
      request.current = null
      if (!abort.signal.aborted) setPending(undefined)
    }
  }

  async function dispatch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (request.current) return
    const title = draft.title.trim()
    const assignee = draft.assignee.trim()
    const deadline = `${draft.due_at}+08:00`
    const due = Date.parse(deadline)
    if (!title || !assignee || !Number.isFinite(due) || due <= Date.now()) {
      setError('请填写任务名称、负责人，以及晚于当前时间的截止时间。')
      return
    }
    const abort = new AbortController()
    request.current = abort
    setPending('dispatch')
    setError('')
    try {
      const saved = await api<VideoReview>(path + '/inspection-task', {
        method: 'POST', signal: abort.signal,
        body: JSON.stringify({ title, assignee, due_at: deadline, note: draft.note.trim() }),
      })
      if (!abort.signal.aborted) onSaved(saved)
    } catch (cause) {
      if (!abort.signal.aborted) setError(reviewError(cause))
    } finally {
      request.current = null
      if (!abort.signal.aborted) setPending(undefined)
    }
  }

  return <Modal open title="视频复核派单" okText="确认派单" cancelText="取消" onCancel={() => {
    if (pending !== 'dispatch') onCancel()
  }} onOk={() => form.current?.requestSubmit()} confirmLoading={pending === 'dispatch'}
    closable={pending !== 'dispatch'} keyboard={pending !== 'dispatch'} mask={{ closable: false }}
    cancelButtonProps={{ disabled: pending === 'dispatch' }} okButtonProps={{ disabled: pending === 'plan' }}>
    <div className="video-review-dialog">
      <p>{review.animal_name || review.enclosure_name} · {frameLabel(review.evidence.start_frame, review.evidence.end_frame)}
        {review.evidence.is_demo && <Tag color="gold">演示巡检</Tag>}</p>
      <div><Button disabled={pending === 'dispatch'} loading={pending === 'plan'} onClick={() => void loadPlan()}>生成巡检建议</Button></div>
      {error && <Alert type="error" showIcon title={error} />}
      <form ref={form} className="video-review-form" onSubmit={(event) => void dispatch(event)}>
        <label>任务名称<Input required maxLength={120} disabled={!!pending} value={draft.title}
          onChange={(event) => setDraft({ ...draft, title: event.target.value })} /></label>
        <label>负责人<Input required maxLength={120} disabled={!!pending} value={draft.assignee}
          onChange={(event) => setDraft({ ...draft, assignee: event.target.value })} /></label>
        <label>截止时间（北京时间）<Input required type="datetime-local" disabled={!!pending} value={draft.due_at}
          onChange={(event) => setDraft({ ...draft, due_at: event.target.value })} /></label>
        <label>巡检说明<Input.TextArea maxLength={2000} rows={3} disabled={!!pending} value={draft.note}
          onChange={(event) => setDraft({ ...draft, note: event.target.value })} /></label>
      </form>
      {plan && <details className="video-review-plan">
        <summary>巡检建议依据</summary>
        <ul>{plan.steps.map((step) => <li key={`${step.agent_id}:${step.stage ?? ''}:${step.round ?? ''}`}>
          <strong>{step.name}</strong>{step.summary && <p>{step.summary}</p>}
        </li>)}</ul>
        {plan.sources.length > 0 && <p>{plan.sources.map((source) => source.label).join('、')}</p>}
      </details>}
    </div>
  </Modal>
}

export default function TrackingReviewPanel({ jobId, sequence, frames, currentFrame, initialRange, onPause, onSeek }: {
  jobId: string
  sequence: TrackingSequence
  frames: TrackingFrame[]
  currentFrame?: number
  initialRange?: { start: number; end: number }
  onPause: () => void
  onSeek: (index: number) => void
}) {
  const firstFrame = frames[0]?.frame_index ?? 1
  const lastFrame = frames.at(-1)?.frame_index ?? firstFrame
  const frameNumbers = useMemo(() => new Set(frames.map((frame) => frame.frame_index)), [frames])
  const storageKey = `zoo.video-review.draft.v1:${jobId}`
  const [draft, setDraft] = useState<ReviewDraft>(() => readDraft(storageKey, initialRange ? `${initialRange.start}:${initialRange.end}` : '', {
    start: String(initialRange?.start ?? firstFrame),
    end: initialRange && initialRange.end > initialRange.start ? String(initialRange.end) : '',
    targetKind: 'animal', targetId: '', reviewer: '', note: '', capturedAt: '',
  }))
  const { start, end, targetKind, targetId, reviewer, note, capturedAt } = draft.fields
  const [animals, setAnimals] = useState<Animal[]>([])
  const [enclosures, setEnclosures] = useState<Enclosure[]>([])
  const [reviews, setReviews] = useState<VideoReview[]>([])
  const [selected, setSelected] = useState<VideoReview>()
  const [loading, setLoading] = useState(true)
  const [reviewLoading, setReviewLoading] = useState(true)
  const [reload, setReload] = useState(0)
  const [catalogError, setCatalogError] = useState('')
  const [listError, setListError] = useState('')
  const [formError, setFormError] = useState('')
  const [serviceUnavailable, setServiceUnavailable] = useState(false)
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)
  const request = useRef<AbortController | null>(null)
  const isDemo = sequence.source === 'rgbd1k'

  useEffect(() => { writeDraft(storageKey, draft) }, [storageKey, draft])

  useEffect(() => {
    const abort = new AbortController()
    setLoading(true)
    setCatalogError('')
    void Promise.all([
      api<Animal[]>('/api/animals', { signal: abort.signal }),
      api<Enclosure[]>('/api/enclosures', { signal: abort.signal }),
    ]).then(([nextAnimals, nextEnclosures]) => {
      if (abort.signal.aborted) return
      setAnimals(nextAnimals)
      setEnclosures(nextEnclosures)
    }).catch((cause: unknown) => {
      if (!abort.signal.aborted) setCatalogError(reviewError(cause))
    }).finally(() => {
      if (!abort.signal.aborted) setLoading(false)
    })
    return () => abort.abort()
  }, [reload])

  useEffect(() => {
    const abort = new AbortController()
    setReviewLoading(true)
    setListError('')
    void api<VideoReview[]>(`${reviewEndpoint}?job_id=${encodeURIComponent(jobId)}`, { signal: abort.signal }).then((rows) => {
      if (abort.signal.aborted) return
      setServiceUnavailable(false)
      setReviews((current) => {
        const received = new Map(rows.map((item) => [item.id, item]))
        const added = current.filter((item) => !received.has(item.id))
        for (const item of current) {
          const previous = received.get(item.id)
          if (previous && !previous.inspection_task && item.inspection_task) received.set(item.id, item)
        }
        return [...added, ...received.values()]
      })
      setDraft((current) => {
        if (!current.pending || !rows.some((item) => item.id === current.pending?.id)) return current
        const sameSubmission = current.pending.body === JSON.stringify(reviewPayload(jobId, current.fields))
        return { ...current, pending: null, fields: sameSubmission ? { ...current.fields, note: '' } : current.fields }
      })
    }).catch((cause: unknown) => {
      if (abort.signal.aborted) return
      if (missingReviewEndpoint(cause, true)) setServiceUnavailable(true)
      else setListError(reviewError(cause))
    }).finally(() => {
      if (!abort.signal.aborted) setReviewLoading(false)
    })
    return () => abort.abort()
  }, [jobId, reload])

  useEffect(() => () => request.current?.abort(), [])

  function acceptReview(review: VideoReview) {
    setReviews((current) => [review, ...current.filter((item) => item.id !== review.id)])
  }

  function editDraft(changes: Partial<ReviewFields>) {
    setDraft((current) => ({ ...current, fields: { ...current.fields, ...changes } }))
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (request.current || serviceUnavailable) return
    onPause()
    setFormError('')
    setNotice('')
    const fields = reviewPayload(jobId, draft.fields)
    const { start_frame: startFrame, end_frame: endFrame, captured_at: captured } = fields
    if (!frameNumbers.has(startFrame) || !frameNumbers.has(endFrame) || endFrame < startFrame) {
      setFormError('请选择跟踪结果中的起始帧和结束帧。结束帧须等于或晚于起始帧。')
      return
    }
    for (let frame = startFrame; frame <= endFrame; frame++) {
      if (!frameNumbers.has(frame)) {
        setFormError('所选片段有帧未处理，请缩小范围。')
        return
      }
    }
    if (!targetId || !fields.reviewer || !fields.note) {
      setFormError('请选择关联对象，填写复核人及复核记录。')
      return
    }
    if (captured && !Number.isFinite(Date.parse(captured))) {
      setFormError('请填写有效的视频开拍时间。')
      return
    }
    const body = JSON.stringify(fields)
    const pending = draft.pending?.body === body ? draft.pending : { body, id: crypto.randomUUID() }
    const nextDraft = { ...draft, pending }
    writeDraft(storageKey, nextDraft)
    setDraft(nextDraft)
    const abort = new AbortController()
    request.current = abort
    setSaving(true)
    try {
      const saved = await api<VideoReview>(reviewEndpoint, {
        method: 'POST', signal: abort.signal,
        body: JSON.stringify({ ...fields, request_id: pending.id }),
      })
      if (abort.signal.aborted) return
      acceptReview(saved)
      setDraft({ ...nextDraft, pending: null, fields: { ...draft.fields, note: '' } })
      setNotice('复核记录已保存。')
    } catch (cause) {
      if (abort.signal.aborted) return
      if (missingReviewEndpoint(cause)) setServiceUnavailable(true)
      else setFormError(reviewError(cause))
    } finally {
      request.current = null
      if (!abort.signal.aborted) setSaving(false)
    }
  }

  return <section id="tracking-video-review" className="panel video-review-panel" aria-label="视频证据复核">
    <header className="rgbd-section-head">
      <div><FileTextOutlined /><h2>视频证据复核</h2></div>
      {isDemo && <Tag color="gold">RGBD1K 演示素材</Tag>}
    </header>
    {serviceUnavailable && <Alert className="video-review-connection" type="warning" showIcon title="当前服务没有开放视频复核接口"
      description="更新并重启园务服务后，点击重新连接。已填内容会保留在当前标签页。"
      action={<Button size="small" loading={reviewLoading} onClick={() => setReload((value) => value + 1)}>重新连接</Button>} />}
    <div className="video-review-grid">
      <form className="video-review-form" aria-label="新建复核记录" onSubmit={(event) => void save(event)}>
        <h3>记录复核</h3>
        {isDemo && <p className="rgbd-hint">关联到动物或馆舍的记录将标为演示。</p>}
        <fieldset className="video-review-frames" disabled={saving}>
          <legend>选取已处理的画面</legend>
          <label>起始帧<input required type="number" min={firstFrame} max={lastFrame} value={start}
            onFocus={onPause} onChange={(event) => editDraft({ start: event.target.value })} /></label>
          <label>结束帧（可选）<input type="number" min={firstFrame} max={lastFrame} value={end}
            placeholder="留空即单帧" onFocus={onPause} onChange={(event) => editDraft({ end: event.target.value })} /></label>
          <div className="video-review-actions">
            <Button size="small" disabled={currentFrame === undefined || saving} onClick={() => {
              if (currentFrame === undefined) return
              onPause()
              editDraft({ start: String(currentFrame), end: '' })
            }}>取当前帧</Button>
            <Button size="small" disabled={currentFrame === undefined || saving} onClick={() => {
              if (currentFrame === undefined) return
              onPause()
              editDraft({ end: String(currentFrame) })
            }}>设为结束帧</Button>
          </div>
        </fieldset>
        {catalogError && <Alert type="error" showIcon title="无法读取动物或馆舍资料" description={catalogError}
          action={<Button size="small" onClick={() => setReload((value) => value + 1)}>重试</Button>} />}
        <div className="video-review-target">
          <label>关联类型<select value={targetKind} disabled={saving} onChange={(event) => {
            editDraft({ targetKind: event.target.value === 'animal' ? 'animal' : 'enclosure', targetId: '' })
          }}><option value="animal">动物</option><option value="enclosure">馆舍</option></select></label>
          <label>{targetKind === 'animal' ? '关联动物' : '关联馆舍'}<select required value={targetId} disabled={loading || saving || !!catalogError}
            onChange={(event) => editDraft({ targetId: event.target.value })}>
            <option value="">{loading ? '正在读取…' : '请选择'}</option>
            {targetKind === 'animal' ? animals.map((animal) => <option key={animal.id} value={animal.id}>{animal.name} · {animal.enclosure_name}</option>)
              : enclosures.map((enclosure) => <option key={enclosure.id} value={enclosure.id}>{enclosure.name}</option>)}
          </select></label>
        </div>
        <label>复核人<Input required maxLength={120} disabled={saving} value={reviewer}
          onChange={(event) => editDraft({ reviewer: event.target.value })} /></label>
        <label>复核记录<Input.TextArea required maxLength={2000} rows={3} disabled={saving} value={note}
          placeholder="填写在画面中观察到的情况" onChange={(event) => editDraft({ note: event.target.value })} /></label>
        <label>视频开拍时间（可选，北京时间）<Input type="datetime-local" disabled={saving} value={capturedAt}
          onChange={(event) => editDraft({ capturedAt: event.target.value })} /><small>填写视频第一帧对应的实际时间。</small></label>
        {formError && !serviceUnavailable && <Alert type="error" showIcon title={formError} />}
        {notice && <p className="video-review-notice" role="status">{notice}</p>}
        <Button type="primary" htmlType="submit" loading={saving} disabled={loading || !!catalogError || serviceUnavailable}>确认保存复核</Button>
      </form>
      <section className="video-review-list" aria-label="已保存的复核记录" aria-busy={reviewLoading}>
        <h3>已保存的复核记录</h3>
        {reviewLoading && !serviceUnavailable && <p className="rgbd-hint"><Spin size="small" /> 正在读取复核记录</p>}
        {listError && !serviceUnavailable && <Alert type="error" showIcon title="无法读取复核记录" description={listError}
          action={<Button size="small" onClick={() => setReload((value) => value + 1)}>重试</Button>} />}
        {!reviewLoading && !listError && !serviceUnavailable && reviews.length === 0 && <p className="rgbd-hint">此跟踪任务暂无复核记录。</p>}
        {reviews.length > 0 && <ul>
          {reviews.map((review) => <li key={review.id} className="video-review-record">
            <div className="video-review-record-head"><strong>{review.animal_name || review.enclosure_name}</strong>
              {review.evidence.is_demo && <Tag color="gold">演示记录</Tag>}</div>
            <p className="rgbd-hint">{frameLabel(review.evidence.start_frame, review.evidence.end_frame)} · {review.reviewer} · {formatTime(review.created_at, true)}</p>
            {review.evidence.captured_at && <p className="rgbd-hint">开拍于 {formatDate(review.evidence.captured_at)} {formatTime(review.evidence.captured_at)}</p>}
            <p className="video-review-note">{review.note}</p>
            <div className="video-review-actions">
              <Link to={evidencePath(review.evidence)} onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
                if (initialRange?.start !== review.evidence.start_frame || initialRange.end !== review.evidence.end_frame) return
                event.preventDefault()
                onSeek(review.evidence.start_frame)
              }}>回放证据</Link>
              {review.observation ? <Link to={`/animals?observation=${encodeURIComponent(review.observation.id)}`} state={{ fromVideoReview: true }}>查看观察记录</Link>
                : <Link to={`/map?enclosure=${encodeURIComponent(review.enclosure_id)}`}>查看馆舍</Link>}
              {review.inspection_task ? <Link to={`/tasks?task=${encodeURIComponent(review.inspection_task.id)}`} state={{ fromVideoReview: true }}>查看巡检任务</Link>
                : <Button size="small" onClick={() => setSelected(review)}>制定巡检任务</Button>}
            </div>
          </li>)}
        </ul>}
      </section>
    </div>
    {selected && <DispatchDialog key={selected.id} review={selected} onCancel={() => setSelected(undefined)} onSaved={(review) => {
      acceptReview(review)
      setSelected(undefined)
    }} />}
  </section>
}
