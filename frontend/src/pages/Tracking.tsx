import {
  AimOutlined, ApartmentOutlined, ClockCircleOutlined, DatabaseOutlined, ExperimentOutlined,
  PauseOutlined, PictureOutlined, PlayCircleOutlined, ReloadOutlined, StepBackwardOutlined,
  StepForwardOutlined, UploadOutlined,
} from '@ant-design/icons'
import { Alert, Button, Empty, Input, InputNumber, Progress, Select, Skeleton, Tag } from 'antd'
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type PointerEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api, type TrackingBox, type TrackingFrame, type TrackingJob, type TrackingSequence, type TrackingStatus } from '../api'
import TrackingReviewPanel from './TrackingReviewPanel'
import './tracking.css'

const jobStorageKey = 'zoo.rgbd.lastJob'
const videoExtensions = ['.mp4', '.mov', '.avi', '.mkv', '.webm', '.m4v']
const videoSizeLimit = 200 * 1024 * 1024
const descriptionCount = {
  max: 160,
  strategy: (value: string) => Array.from(value).length,
  exceedFormatter: (value: string, { max }: { max: number }) => Array.from(value).slice(0, max).join(''),
}
const speedOptions = [0.5, 1, 2].map((value) => ({ value, label: value + '×' }))
const jobStatus = {
  queued: { text: '排队中', color: 'gold' },
  running: { text: '跟踪中', color: 'processing' },
  completed: { text: '已完成', color: 'success' },
  failed: { text: '失败', color: 'error' },
} as const
const trackingModes: Record<NonNullable<TrackingFrame['tracking_mode']>, string> = {
  rgbd: 'RGB-D',
  rgb_fallback: 'RGB 接管',
  rgb: 'RGB',
  rgbl: 'RGB + 语言',
}
const depthStates: Record<NonNullable<TrackingFrame['depth_status']>, string> = {
  ok: '深度正常',
  missing: '深度帧缺失',
  invalid: '深度帧无效',
  low_validity: '深度有效像素不足',
  frozen: '深度画面冻结',
  recovering: '深度恢复确认中',
}

type PreviewRequest = { sequenceId: string; index: number; withDepth: boolean; sourceFrame?: number }
type PreviewFrames = PreviewRequest & { rgb: string; depth?: string }
type Selection = { index: number; box: TrackingBox }
type Position = { x: number; y: number }
type FrameRange = { start: number; end: number }
type EvidenceLink = { jobId: string; range?: FrameRange }

function parseEvidenceLink(params: URLSearchParams): { link?: EvidenceLink; error?: string } {
  if (!['job', 'frame', 'end'].some((key) => params.has(key))) return {}
  const jobId = params.get('job')
  if (!jobId || !/^[0-9a-f]{32}$/.test(jobId) || params.getAll('job').length !== 1) return { error: '链接中的跟踪任务编号无效。' }
  const frame = params.get('frame')
  const end = params.get('end')
  if (frame === null && end === null) return { link: { jobId } }
  const startFrame = Number(frame)
  const endFrame = end === null ? startFrame : Number(end)
  if (!frame || !/^\d+$/.test(frame) || (end !== null && !/^\d+$/.test(end)) ||
    params.getAll('frame').length > 1 || params.getAll('end').length > 1 ||
    !Number.isSafeInteger(startFrame) || !Number.isSafeInteger(endFrame) || startFrame < 1 || endFrame < startFrame) {
    return { error: '链接中的帧范围无效。' }
  }
  return { link: { jobId, range: { start: startFrame, end: endFrame } } }
}

function storedJob() {
  try { return sessionStorage.getItem(jobStorageKey) ?? '' } catch { return '' }
}

function storeJob(id: string) {
  try {
    if (id) sessionStorage.setItem(jobStorageKey, id)
    else sessionStorage.removeItem(jobStorageKey)
  } catch { /* The current task remains available on the page. */ }
}

function errorMessage(cause: unknown) {
  return cause instanceof Error ? cause.message : '请求未完成，请重试。'
}

function usePreviewFrames(sequenceId: string, index: number, withDepth: boolean, retry: number, sourceFrame?: number) {
  const [frames, setFrames] = useState<PreviewFrames>()
  const [error, setError] = useState<PreviewRequest & { message: string }>()

  useEffect(() => {
    if (!sequenceId) return
    const controller = new AbortController()
    const base = '/api/tracking/sequences/' + encodeURIComponent(sequenceId) + '/frames/' + index
    const query = sourceFrame === undefined ? '' : '?source_frame=' + sourceFrame
    setError(undefined)

    async function getFrame(kind: 'rgb' | 'depth', name: string) {
      const response = await fetch(base + '/' + kind + query, { signal: controller.signal })
      if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) {
        throw new Error(name + '加载失败（第 ' + index + ' 帧）。')
      }
      return response.blob()
    }

    const depthPreview = withDepth ? getFrame('depth', '深度帧').catch(() => undefined) : undefined
    void Promise.all([getFrame('rgb', '彩色帧'), depthPreview]).then(([rgb, depth]) => {
      if (controller.signal.aborted) return
      setFrames({
        sequenceId, index, withDepth, sourceFrame,
        rgb: URL.createObjectURL(rgb),
        depth: depth ? URL.createObjectURL(depth) : undefined,
      })
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError({ sequenceId, index, withDepth, sourceFrame, message: errorMessage(cause) })
    })

    return () => controller.abort()
  }, [sequenceId, index, withDepth, retry, sourceFrame])

  useEffect(() => () => {
    if (!frames) return
    URL.revokeObjectURL(frames.rgb)
    if (frames.depth) URL.revokeObjectURL(frames.depth)
  }, [frames])

  return {
    frames: frames?.sequenceId === sequenceId && frames.withDepth === withDepth ? frames : undefined,
    error: error?.sequenceId === sequenceId && error.index === index && error.withDepth === withDepth &&
      error.sourceFrame === sourceFrame ? error.message : '',
  }
}

function imagePosition(event: PointerEvent<HTMLDivElement>, sequence: TrackingSequence): Position {
  const rect = event.currentTarget.getBoundingClientRect()
  return {
    x: Math.round(Math.max(0, Math.min(sequence.width, (event.clientX - rect.left) * sequence.width / rect.width))),
    y: Math.round(Math.max(0, Math.min(sequence.height, (event.clientY - rect.top) * sequence.height / rect.height))),
  }
}

function boxBetween(a: Position, b: Position): TrackingBox {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) }
}

function FrameViewer({ kind, sequence, image, index, box, initial, unavailable = false, single = false, editable = false, drawing = false, onBox }: {
  kind: 'rgb' | 'depth'
  sequence: TrackingSequence
  image?: string
  index: number
  box?: TrackingBox | null
  initial: boolean
  unavailable?: boolean
  single?: boolean
  editable?: boolean
  drawing?: boolean
  onBox?: (box: TrackingBox) => void
}) {
  const anchor = useRef<{ pointerId: number; position: Position } | null>(null)
  const [draft, setDraft] = useState<TrackingBox | null>(null)
  const [failedImage, setFailedImage] = useState<string>()
  const visibleBox = editable && draft ? draft : box
  const isColor = kind === 'rgb'
  const label = isColor ? 'RGB 彩色' : '深度'
  const showImage = image && image !== failedImage

  return (
    <figure className="rgbd-viewer" style={single ? { width: `min(100%, ${56 * sequence.width / sequence.height}vh)` } : undefined}>
      <figcaption><span className={'rgbd-channel rgbd-' + kind}>{label}</span><span>第 {index} 帧</span></figcaption>
      <div
        className={'rgbd-image' + (editable ? ' rgbd-editable' : '') + (drawing ? ' rgbd-drawing' : '')}
        style={{ aspectRatio: sequence.width + ' / ' + sequence.height }}
        onPointerDown={editable && image ? (event) => {
          if (event.button !== 0 || (event.pointerType === 'touch' && !drawing)) return
          event.preventDefault()
          const position = imagePosition(event, sequence)
          anchor.current = { pointerId: event.pointerId, position }
          setDraft(boxBetween(position, position))
          event.currentTarget.setPointerCapture(event.pointerId)
        } : undefined}
        onPointerMove={(event) => {
          if (!anchor.current || anchor.current.pointerId !== event.pointerId) return
          setDraft(boxBetween(anchor.current.position, imagePosition(event, sequence)))
        }}
        onPointerUp={(event) => {
          if (!anchor.current || anchor.current.pointerId !== event.pointerId) return
          const next = boxBetween(anchor.current.position, imagePosition(event, sequence))
          anchor.current = null
          setDraft(null)
          if (editable && next.width >= 2 && next.height >= 2) onBox?.(next)
        }}
        onLostPointerCapture={() => { anchor.current = null; setDraft(null) }}
      >
        {showImage
          ? <img src={image} alt={sequence.name + '第 ' + index + ' 帧' + label + '图像'} draggable={false}
              onError={isColor ? undefined : () => setFailedImage(image)} />
          : unavailable || image
            ? <div className="rgbd-frame-loading rgbd-frame-unavailable">深度画面不可用</div>
            : <div className="rgbd-frame-loading" aria-label={'正在读取' + label + '帧'}><PictureOutlined /></div>}
        {showImage && visibleBox && (
          <span className={'rgbd-box' + (initial || draft ? ' rgbd-box-initial' : '')} aria-hidden="true"
            style={{
              left: visibleBox.x / sequence.width * 100 + '%',
              top: visibleBox.y / sequence.height * 100 + '%',
              width: visibleBox.width / sequence.width * 100 + '%',
              height: visibleBox.height / sequence.height * 100 + '%',
            }} />
        )}
      </div>
    </figure>
  )
}

function timeLabel(milliseconds: number) {
  const seconds = Math.max(0, Math.floor(milliseconds / 100))
  return Math.floor(seconds / 600) + ':' + String(Math.floor(seconds / 10) % 60).padStart(2, '0') + '.' + (seconds % 10)
}

function FrameTrackingStatus({ frame }: { frame: TrackingFrame }) {
  const mode = frame.tracking_mode && trackingModes[frame.tracking_mode]
  const depth = frame.depth_status && depthStates[frame.depth_status]
  const ratio = frame.depth_valid_ratio
  if (!mode && !depth) return null
  return (
    <span className="rgbd-frame-status">
      {mode && <Tag color={frame.tracking_mode === 'rgb_fallback' ? 'warning' : undefined}>本帧 {mode}</Tag>}
      {depth && <span>{depth}{ratio != null && ' · 有效像素 ' + (ratio * 100).toFixed(1) + '%'}</span>}
    </span>
  )
}

function Coordinates({ sequence, box, onApply, disabled }: {
  sequence: TrackingSequence
  box?: TrackingBox
  onApply: (box: TrackingBox) => void
  disabled: boolean
}) {
  const [error, setError] = useState('')
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    const next = {
      x: Number(values.get('x')), y: Number(values.get('y')),
      width: Number(values.get('width')), height: Number(values.get('height')),
    }
    if (next.x + next.width > sequence.width || next.y + next.height > sequence.height) {
      setError('目标框需要完整落在图像内。')
      return
    }
    setError('')
    onApply(next)
  }

  return (
    <details className="rgbd-coordinate-editor">
      <summary>输入目标坐标</summary>
      <form onSubmit={submit}>
        <div className="rgbd-coordinate-grid">
          {([
            ['x', '左上角 X', 0, sequence.width - 2], ['y', '左上角 Y', 0, sequence.height - 2],
            ['width', '宽度', 2, sequence.width], ['height', '高度', 2, sequence.height],
          ] as const).map(([key, label, min, max]) => (
            <label key={key}>{label}<input name={key} type="number" min={min} max={max}
              defaultValue={box ? Math.round(box[key]) : undefined} disabled={disabled} required /></label>
          ))}
        </div>
        {error && <p role="alert" className="rgbd-coordinate-error">{error}</p>}
        <Button size="small" htmlType="submit" disabled={disabled}>应用到当前帧</Button>
      </form>
    </details>
  )
}

export default function TrackingPage() {
  const [params, setParams] = useSearchParams()
  const { link, error } = useMemo(() => parseEvidenceLink(params), [params])
  const evidenceKey = JSON.stringify(['job', 'frame', 'end'].map((key) => params.getAll(key)))
  return <TrackingWorkspace key={evidenceKey} evidenceLink={link} invalidLink={error} onExitLink={() => {
    const next = new URLSearchParams(params)
    for (const key of ['job', 'frame', 'end']) next.delete(key)
    setParams(next)
  }} />
}

function TrackingWorkspace({ evidenceLink, invalidLink, onExitLink }: {
  evidenceLink?: EvidenceLink
  invalidLink?: string
  onExitLink: () => void
}) {
  const [status, setStatus] = useState<TrackingStatus>()
  const [sequences, setSequences] = useState<TrackingSequence[]>([])
  const [sequenceId, setSequenceId] = useState('')
  const [configLoading, setConfigLoading] = useState(true)
  const [configError, setConfigError] = useState('')
  const [reload, setReload] = useState(0)
  const [frameIndex, setFrameIndex] = useState(1)
  const [retryFrame, setRetryFrame] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [drawing, setDrawing] = useState(false)
  const [selection, setSelection] = useState<Selection>()
  const [description, setDescription] = useState('')
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [frameLimit, setFrameLimit] = useState(120)
  const [jobId, setJobId] = useState(() => evidenceLink?.jobId ?? (invalidLink ? '' : storedJob()))
  const [job, setJob] = useState<TrackingJob>()
  const [recentJobs, setRecentJobs] = useState<TrackingJob[]>([])
  const [results, setResults] = useState<TrackingFrame[]>([])
  const [retryJob, setRetryJob] = useState(0)
  const [jobError, setJobError] = useState('')
  const [linkError, setLinkError] = useState(invalidLink ?? '')
  const [submitting, setSubmitting] = useState(false)
  const submitController = useRef<AbortController | null>(null)
  const uploadController = useRef<AbortController | null>(null)
  const videoInput = useRef<HTMLInputElement>(null)
  const playback = useRef<HTMLElement>(null)
  const linkedRange = evidenceLink?.range

  useEffect(() => {
    const abort = new AbortController()
    setConfigLoading(true)
    setConfigError('')
    void Promise.allSettled([
      api<TrackingStatus>('/api/tracking/status', { signal: abort.signal }),
      api<TrackingSequence[]>('/api/tracking/sequences', { signal: abort.signal }),
      api<TrackingJob[]>('/api/tracking/jobs', { signal: abort.signal }),
    ]).then(([service, catalog, history]) => {
      if (abort.signal.aborted) return
      setConfigLoading(false)
      if (service.status === 'fulfilled') setStatus(service.value)
      if (catalog.status === 'fulfilled') {
        setSequences(catalog.value)
        setSequenceId((current) => {
          if (evidenceLink) return current
          if (catalog.value.some((item) => item.id === current)) return current
          return catalog.value[0]?.id ?? ''
        })
      }
      if (history.status === 'fulfilled' && Array.isArray(history.value)) setRecentJobs(history.value.slice(0, 6))
      if (service.status === 'rejected') setConfigError(errorMessage(service.reason))
      else if (catalog.status === 'rejected') setConfigError(errorMessage(catalog.reason))
    })
    return () => abort.abort()
  }, [evidenceLink, reload])

  useEffect(() => () => {
    submitController.current?.abort()
    uploadController.current?.abort()
  }, [])

  useEffect(() => {
    if (!jobId) return
    const abort = new AbortController()
    let timeout: number | undefined
    let firstUpdate = true
    const path = '/api/tracking/jobs/' + encodeURIComponent(jobId)

    async function refresh() {
      try {
        const next = await api<TrackingJob>(path, { signal: abort.signal })
        if (abort.signal.aborted) return
        setJob(next)
        setRecentJobs((current) => [next, ...current.filter((item) => item.id !== next.id)].slice(0, 6))
        setSequenceId(next.sequence_id)
        setJobError('')
        if (firstUpdate) {
          if (!linkedRange) setFrameIndex(next.start_frame)
          setDescription(next.description ?? '')
          firstUpdate = false
        }
        if (next.status === 'queued' || next.status === 'running') {
          timeout = window.setTimeout(refresh, 1000)
          return
        }
        if (next.status === 'completed') {
          const rows = await api<TrackingFrame[]>(path + '/frames', { signal: abort.signal })
          if (abort.signal.aborted) return
          if (linkedRange) {
            const frameNumbers = new Set(rows
              .filter((row) => row.frame_index >= linkedRange.start && row.frame_index <= linkedRange.end)
              .map((row) => row.frame_index))
            const linkedLength = linkedRange.end - linkedRange.start + 1
            if (linkedLength !== frameNumbers.size) {
              setLinkError('这段帧范围不在该任务的跟踪结果中。')
              return
            }
            setFrameIndex(linkedRange.start)
          }
          setResults(rows)
        } else if (linkedRange) {
          setLinkError('跟踪任务未完成，无法回放这段证据。')
        }
      } catch (cause) {
        if (!abort.signal.aborted) setJobError(errorMessage(cause))
      }
    }
    void refresh()
    return () => { abort.abort(); window.clearTimeout(timeout) }
  }, [jobId, linkedRange, retryJob])

  const activeSequence = sequences.find((item) => item.id === sequenceId)
  const languageEnabled = status?.language_enabled ?? false
  const draftDescription = description.trim()
  const activeJob = job?.status === 'failed' ? undefined : job
  const withLanguage = Boolean(activeJob ? activeJob.description : draftDescription)
  const withDepth = !withLanguage && (activeJob?.modality ?? activeSequence?.modality) !== 'rgb'
  const jobBusy = Boolean(job?.status === 'queued' || job?.status === 'running')
  const viewingResult = job?.status === 'completed' && results.length > 0
  const linkedView = Boolean(evidenceLink || invalidLink)
  const linkedError = linkError || (linkedView ? jobError : '') ||
    (evidenceLink && job && !configLoading && !activeSequence ? '无法读取这项任务的视频序列。' : '')
  const waitForLink = linkedView && !linkedError && (!job || (linkedRange && !viewingResult))
  const sequence = linkedError || waitForLink ? undefined : activeSequence
  const minFrame = viewingResult ? linkedRange?.start ?? job.start_frame : 1
  const jobEnd = job ? job.start_frame + job.frame_count - 1 : 1
  const maxFrame = viewingResult ? linkedRange?.end ?? jobEnd : sequence?.frame_count ?? 1
  const reviewFrames = useMemo(() => linkedRange
    ? results.filter((frame) => frame.frame_index >= linkedRange.start && frame.frame_index <= linkedRange.end)
    : results, [linkedRange, results])
  const requestedFrame = Math.min(maxFrame, Math.max(minFrame, frameIndex))
  const playbackActive = playing && requestedFrame < maxFrame
  const resultsByIndex = useMemo(() => new Map(results.map((frame) => [frame.frame_index, frame])), [results])
  const sourceFrames = viewingResult && sequence?.source === 'rgbd1k' ? resultsByIndex : undefined
  const { frames: preview, error: frameError } = usePreviewFrames(
    sequence?.id ?? '', requestedFrame, withDepth, retryFrame, sourceFrames?.get(requestedFrame)?.source_frame,
  )
  const frames = preview && preview.sourceFrame === sourceFrames?.get(preview.index)?.source_frame ? preview : undefined
  const visibleFrame = frames?.index ?? requestedFrame
  const currentResult = resultsByIndex.get(visibleFrame)
  const box = viewingResult ? (currentResult?.lost ? undefined : currentResult?.box)
    : selection?.index === visibleFrame ? selection.box : undefined
  const imageReady = Boolean(frames && frames.index === requestedFrame && !frameError)
  const editable = imageReady && !linkedView && !playbackActive && !jobBusy && !submitting && !uploading && job?.status !== 'completed' && (!jobId || Boolean(job))
  const maxFramesAllowed = Math.min(2000, Math.max(1, (sequence?.frame_count ?? 1) - (selection?.index ?? 1) + 1))
  const effectiveLimit = Math.min(frameLimit, maxFramesAllowed)
  const lostCount = results.reduce((count, row) => count + Number(row.lost), 0)
  const sequenceChoices = [
    {
      label: '动物 RGB-D 序列',
      options: sequences.filter((item) => item.source !== 'upload').map((item) => ({
        value: item.id, label: item.name === item.id ? item.name : item.name + ' · ' + item.id,
      })),
    },
    {
      label: '上传的 RGB 视频',
      options: sequences.filter((item) => item.source === 'upload').map((item) => ({ value: item.id, label: item.name })),
    },
  ].filter((group) => group.options.length > 0)

  useEffect(() => {
    if (!sequence || !playbackActive || !imageReady) return
    const timer = window.setTimeout(() => setFrameIndex(requestedFrame + 1), 1000 / (sequence.fps * speed))
    return () => window.clearTimeout(timer)
  }, [sequence, playbackActive, imageReady, requestedFrame, speed])

  useEffect(() => {
    if (linkedRange && viewingResult && sequence) playback.current?.scrollIntoView({ block: 'start' })
  }, [linkedRange, viewingResult, sequence])

  function goTo(index: number) {
    setPlaying(false)
    setFrameIndex(Math.min(maxFrame, Math.max(minFrame, index)))
  }

  function clearJob() {
    setJobId('')
    setJob(undefined)
    setResults([])
    setJobError('')
    setDescription('')
    storeJob('')
  }

  function clearSelection() {
    setDrawing(false)
    setSelection(undefined)
  }

  function selectSequence(id: string) {
    setPlaying(false)
    clearSelection()
    setSequenceId(id)
    setFrameIndex(1)
    clearJob()
  }

  async function uploadVideo(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file || uploadController.current || submitController.current || jobBusy) return
    const filename = file.name.toLowerCase()
    if (!videoExtensions.some((extension) => filename.endsWith(extension))) {
      setUploadError('请选择 MP4、MOV、AVI、MKV、WebM 或 M4V 视频。')
      return
    }
    if (file.size === 0 || file.size > videoSizeLimit) {
      setUploadError(file.size === 0 ? '文件为空，请重新选择。' : '视频大小不能超过 200 MiB。')
      return
    }

    const controller = new AbortController()
    uploadController.current = controller
    setUploadError('')
    setUploading(true)
    setPlaying(false)
    setDrawing(false)
    try {
      const next = await api<TrackingSequence>('/api/tracking/uploads?filename=' + encodeURIComponent(file.name), {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file, signal: controller.signal,
      })
      if (controller.signal.aborted) return
      setSequences((current) => [...current.filter((item) => item.id !== next.id), next])
      selectSequence(next.id)
    } catch (cause) {
      if (!controller.signal.aborted) setUploadError(errorMessage(cause))
    } finally {
      if (uploadController.current === controller) {
        uploadController.current = null
        if (!controller.signal.aborted) setUploading(false)
      }
    }
  }

  function applyBox(next: TrackingBox) {
    setSelection({ index: visibleFrame, box: next })
    setDrawing(false)
    setPlaying(false)
  }

  function viewJob(item: TrackingJob) {
    if (item.id === jobId) return
    setPlaying(false)
    clearSelection()
    setSequenceId(item.sequence_id)
    setFrameIndex(item.start_frame)
    setResults([])
    setJobError('')
    setDescription(item.description ?? '')
    setJob(item)
    setJobId(item.id)
    storeJob(item.id)
  }

  async function startJob() {
    if (!status?.enabled || !sequence || !selection || submitController.current || uploadController.current || jobBusy
      || (draftDescription && !languageEnabled)) return
    const controller = new AbortController()
    submitController.current = controller
    setSubmitting(true)
    setJobError('')
    setPlaying(false)
    setDrawing(false)
    try {
      const next = await api<TrackingJob>('/api/tracking/jobs', {
        method: 'POST', signal: controller.signal,
        body: JSON.stringify({
          sequence_id: sequence.id, initial_box: selection.box, start_frame: selection.index, max_frames: effectiveLimit,
          ...(draftDescription ? { description: draftDescription } : {}),
        }),
      })
      if (controller.signal.aborted) return
      setResults([])
      setJob(next)
      setJobId(next.id)
      setFrameIndex(next.start_frame)
      storeJob(next.id)
    } catch (cause) {
      if (!controller.signal.aborted) setJobError(errorMessage(cause))
    } finally {
      submitController.current = null
      if (!controller.signal.aborted) setSubmitting(false)
    }
  }

  return (
    <div className="rgbd-workspace">
      <div className="page-heading">
        <div><h1>RGB-D 跟踪</h1><p>选择动物序列或上传普通视频，框选目标后开始跟踪。</p></div>
        {linkedView ? <Button onClick={onExitLink}>返回跟踪工作台</Button>
          : <Button icon={<ReloadOutlined />} loading={configLoading} disabled={uploading}
            onClick={() => setReload((current) => current + 1)}>刷新</Button>}
      </div>
      {configError && <Alert type="error" showIcon title="无法读取跟踪服务" description={configError} />}
      {status && (!status.enabled || !status.upload_enabled) && (
        <Alert type="warning" showIcon title={!status.enabled ? '跟踪模型未就绪' : '视频上传未就绪'} description={status.message} />
      )}
      {linkedError ? (
        <Alert type="error" showIcon title="无法打开跟踪证据" description={linkedError}
          action={jobError ? <Button size="small" onClick={() => {
            setJobError(''); setRetryJob((value) => value + 1)
          }}>重试</Button> : undefined} />
      ) : waitForLink || (configLoading && !sequence) ? (
        <div className="panel page-skeleton"><Skeleton active paragraph={{ rows: 5 }} /></div>
      ) : (
        <>
          <section className="panel rgbd-sequence" aria-label="视频来源">
            <div className="rgbd-sequence-select">
              <span className="rgbd-tool-icon"><DatabaseOutlined /></span>
              <div><label htmlFor="rgbd-sequence">视频来源</label>
                <Select id="rgbd-sequence" showSearch={{ optionFilterProp: 'label' }} value={sequenceId || undefined} placeholder="请选择序列或已上传视频"
                  disabled={linkedView || jobBusy || submitting || uploading}
                  options={sequenceChoices}
                  onChange={selectSequence} />
              </div>
            </div>
            <dl className="rgbd-sequence-meta">
              {sequence && <>
                <div><dt>跟踪模式</dt><dd>{withLanguage ? 'RGB + 语言' : withDepth ? 'RGB-D' : 'RGB'}</dd></div>
                <div><dt>{withDepth ? '成对帧数' : '视频帧数'}</dt><dd>{sequence.frame_count.toLocaleString('zh-CN')}</dd></div>
                <div><dt>分辨率</dt><dd>{sequence.width} × {sequence.height}</dd></div>
              </>}
            </dl>
            <div className="rgbd-upload" aria-busy={uploading}>
              <input ref={videoInput} type="file" hidden accept={videoExtensions.join(',')} aria-label="选择要上传的视频" onChange={(event) => void uploadVideo(event)} />
              <Button icon={<UploadOutlined />} loading={uploading} aria-describedby="rgbd-upload-limits"
                disabled={linkedView || !status?.upload_enabled || configLoading || jobBusy || submitting}
                onClick={() => videoInput.current?.click()}>{uploading ? '上传并解码中' : '上传视频'}</Button>
              <p id="rgbd-upload-limits">MP4、MOV、AVI、MKV、WebM、M4V<br />不超过 200 MiB、6,000 帧</p>
            </div>
          </section>
          {uploadError && <Alert type="error" showIcon title="视频上传失败" description={uploadError} />}
          {sequence ? (
            <div className="rgbd-content">
              <section ref={playback} className="panel rgbd-playback" aria-label={withDepth ? '双路回放' : '彩色视频回放'}>
                <header className="rgbd-section-head">
                  <div><PictureOutlined /><h2>{withDepth ? '双路回放' : '彩色视频回放'}</h2></div>
                  <span>{sequence.source === 'rgbd1k' && 'RGBD1K 演示素材 · '}
                    {viewingResult ? '跟踪结果' : sequence.modality === 'rgbd' ? '原始序列' : '原始视频'}</span>
                </header>
                {linkedRange && <div className="rgbd-evidence-range">
                  <span>{linkedRange.start === linkedRange.end ? `证据帧 · 第 ${linkedRange.start} 帧` : `证据片段 · 第 ${linkedRange.start}–${linkedRange.end} 帧`}</span>
                  <Button size="small" onClick={() => goTo(linkedRange.start)}>回到起始帧</Button>
                  {linkedRange.end > linkedRange.start && <Button size="small" onClick={() => goTo(linkedRange.end)}>查看结束帧</Button>}
                </div>}
                {frameError && <Alert className="rgbd-frame-error" type="error" showIcon title={frameError}
                  action={<Button size="small" onClick={() => setRetryFrame((current) => current + 1)}>重试</Button>} />}
                <div className={'rgbd-pair' + (withDepth ? '' : ' rgbd-single')}>
                  <FrameViewer kind="rgb" sequence={sequence} index={visibleFrame} image={frames?.rgb}
                    box={box} initial={!viewingResult} single={!withDepth} editable={editable} drawing={drawing && editable} onBox={applyBox} />
                  {withDepth && <FrameViewer kind="depth" sequence={sequence} index={visibleFrame} image={frames?.depth}
                    box={box} initial={!viewingResult} unavailable={Boolean(frames && !frames.depth)} />}
                </div>
                {drawing && <p className="rgbd-drawing-tip" role="status"><AimOutlined /> 在彩色画面中拖动，框住要跟踪的目标。</p>}
                <div className="rgbd-play-controls">
                  <div className="rgbd-control-buttons">
                    <Button icon={<StepBackwardOutlined />} aria-label="上一帧" disabled={requestedFrame <= minFrame} onClick={() => goTo(requestedFrame - 1)} />
                    <Button type="primary" icon={playbackActive ? <PauseOutlined /> : <PlayCircleOutlined />}
                      aria-label={playbackActive ? '暂停' : '播放'}
                      disabled={maxFrame <= minFrame || drawing}
                      onClick={() => {
                        if (playbackActive) { setPlaying(false); return }
                        if (requestedFrame >= maxFrame) setFrameIndex(minFrame)
                        setPlaying(true)
                      }} />
                    <Button icon={<StepForwardOutlined />} aria-label="下一帧" disabled={requestedFrame >= maxFrame} onClick={() => goTo(requestedFrame + 1)} />
                  </div>
                  <input className="rgbd-timeline" aria-label="回放帧" type="range" min={minFrame} max={maxFrame} value={requestedFrame}
                    disabled={minFrame === maxFrame} onChange={(event) => goTo(Number(event.target.value))} />
                  <Select className="rgbd-speed" aria-label="播放速度" options={speedOptions} value={speed} onChange={setSpeed} />
                </div>
                <div className="rgbd-play-meta">
                  <span><ClockCircleOutlined /> {timeLabel(currentResult?.timestamp_ms ?? (visibleFrame - 1) * 1000 / sequence.fps)}</span>
                  <span>{imageReady ? '第 ' + visibleFrame + ' / ' + maxFrame + ' 帧' : '等待第 ' + requestedFrame + ' 帧'}</span>
                  {viewingResult && currentResult && <FrameTrackingStatus frame={currentResult} />}
                  {viewingResult && currentResult && (
                    <span className={currentResult.lost ? 'rgbd-lost-label' : 'rgbd-found-label'}>
                      {currentResult.lost ? '跟踪低可信' : '目标已定位'}
                      {currentResult.confidence != null && ' · 置信度 ' + (currentResult.confidence * 100).toFixed(1) + '%'}
                    </span>
                  )}
                </div>
              </section>

              <aside className="panel rgbd-settings" aria-label="跟踪任务">
                <header className="rgbd-section-head"><div><ExperimentOutlined /><h2>跟踪任务</h2></div></header>
                <dl className="rgbd-model">
                  <dt>跟踪模型</dt>
                  <dd>{status?.backend ?? '等待服务连接'}</dd>
                </dl>
                {job && (
                  <div className="rgbd-job" aria-live="polite">
                    <div className="rgbd-job-label">
                      <strong>{job.model_version ?? status?.backend ?? '跟踪任务'}</strong>
                      <Tag color={jobStatus[job.status].color}>{jobStatus[job.status].text}</Tag>
                    </div>
                    <Progress showInfo={false} percent={Math.min(100, Math.round(job.processed_frames * 100 / Math.max(1, job.frame_count)))}
                      status={job.status === 'failed' ? 'exception' : jobBusy ? 'active' : 'success'} />
                    <p>已处理 {job.processed_frames} / {job.frame_count} 帧</p>
                    {job.description && (
                      <dl className="rgbd-job-description">
                        <dt>任务目标描述</dt>
                        <dd>{job.description}</dd>
                      </dl>
                    )}
                    {job.status === 'failed' && <p className="rgbd-coordinate-error">{job.error || '跟踪任务失败，请重新运行。'}</p>}
                    {viewingResult && <p>低可信 {lostCount} 帧 · 共 {results.length} 帧结果</p>}
                    {job.status === 'completed' && !viewingResult && !jobError && <p>正在读取逐帧结果。</p>}
                    {viewingResult && <Button size="small" onClick={() => {
                      setPlaying(false)
                      document.getElementById('tracking-video-review')?.scrollIntoView({ block: 'start' })
                    }}>复核视频证据</Button>}
                    {!linkedView && !jobBusy && <Button size="small" disabled={uploading} onClick={() => {
                      clearJob(); clearSelection(); setPlaying(false); setFrameIndex(1)
                    }}>新建任务</Button>}
                  </div>
                )}
                {jobError && <Alert type="error" title={jobError} showIcon
                  action={jobId && <div className="rgbd-error-actions">
                    <Button size="small" onClick={() => setRetryJob((value) => value + 1)}>重试</Button>
                    {!job && <Button size="small" onClick={clearJob}>关闭任务</Button>}
                  </div>} />}
                {!linkedView && job?.status !== 'completed' && (
                  <div className="rgbd-task-form">
                    <div className="rgbd-setting-title">目标框</div>
                    <p className="rgbd-hint">
                      {selection ? '从第 ' + selection.index + ' 帧开始跟踪' : '在任意帧暂停后，拖动框选目标。'}
                    </p>
                    <div className="rgbd-box-actions">
                      <Button icon={<AimOutlined />} disabled={!imageReady || jobBusy || submitting || uploading}
                        type={drawing ? 'primary' : 'default'}
                        onClick={() => { setPlaying(false); setDrawing(!drawing) }}>{drawing ? '取消框选' : '框选目标'}</Button>
                      {selection && <Button type="link" disabled={jobBusy || submitting || uploading} onClick={clearSelection}>清除框选</Button>}
                    </div>
                    <Coordinates key={[sequence.id, visibleFrame, selection?.index, selection?.box.x, selection?.box.y, selection?.box.width, selection?.box.height].join(':')}
                      sequence={sequence} box={selection?.index === visibleFrame ? selection.box : undefined}
                      onApply={applyBox} disabled={!imageReady || jobBusy || submitting || uploading} />
                    <div className="rgbd-target-description">
                      <div className="rgbd-description-label">
                        <label className="rgbd-setting-title" htmlFor="rgbd-target-description">目标描述（可选）</label>
                        <span id="rgbd-description-count" className="rgbd-description-count">{descriptionCount.strategy(description)} / {descriptionCount.max}</span>
                      </div>
                      <Input.TextArea id="rgbd-target-description" aria-describedby="rgbd-description-hint rgbd-description-count"
                        value={description} onChange={(event) => setDescription(event.target.value)}
                        placeholder="the brown deer near the fence" autoSize={{ minRows: 2, maxRows: 4 }} count={descriptionCount} allowClear
                        disabled={(!languageEnabled && !description) || jobBusy || submitting || uploading || Boolean(jobId && !job)} />
                      <p className="rgbd-hint" id="rgbd-description-hint">
                        {languageEnabled
                          ? '用简短英文描述目标的外观和位置。填写后，SUTrack 会使用彩色画面和文字跟踪。'
                          : '语言跟踪模型尚未就绪。'}
                      </p>
                    </div>
                    <div className="rgbd-frame-limit">
                      <label htmlFor="rgbd-frame-limit">处理帧数</label>
                      <InputNumber id="rgbd-frame-limit" controls precision={0} min={1} max={maxFramesAllowed} value={effectiveLimit}
                        disabled={jobBusy || submitting || uploading} onChange={(count) => setFrameLimit(count ?? 1)} />
                    </div>
                    <Button type="primary" block icon={<ApartmentOutlined />} loading={submitting}
                      disabled={!status?.enabled || !selection || jobBusy || uploading || Boolean(jobId && !job) || Boolean(draftDescription && !languageEnabled)}
                      onClick={() => void startJob()}>{jobBusy ? '任务进行中' : '开始跟踪'}</Button>
                  </div>
                )}
              </aside>
            </div>
          ) : (
            <div className="panel rgbd-empty">
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有可回放的序列。可上传视频开始跟踪。" />
            </div>
          )}
          {sequence && viewingResult && job && <TrackingReviewPanel key={job.id} jobId={job.id} sequence={sequence}
            frames={reviewFrames} currentFrame={imageReady ? currentResult?.frame_index : undefined} initialRange={linkedRange}
            onPause={() => setPlaying(false)} onSeek={(index) => {
              goTo(index)
              playback.current?.scrollIntoView({ block: 'start' })
            }} />}
          {!linkedView && recentJobs.length > 0 && (
            <section className="panel rgbd-recent" aria-label="最近任务">
              <header className="rgbd-section-head"><div><ClockCircleOutlined /><h2>最近任务</h2></div></header>
              <ul className="rgbd-history">
                {recentJobs.map((item) => (
                  <li key={item.id}>
                    <div>
                      <strong>{sequences.find((entry) => entry.id === item.sequence_id)?.name ?? item.sequence_id}</strong>
                      <span>{item.description ? 'RGB + 语言' : item.modality === 'rgb' ? 'RGB' : 'RGB-D'} · 第 {item.start_frame} 帧起 · {item.frame_count} 帧</span>
                    </div>
                    <Tag color={jobStatus[item.status].color}>{jobStatus[item.status].text}</Tag>
                    <Button type="link" disabled={item.id === jobId || jobBusy || submitting || uploading} onClick={() => viewJob(item)}>查看</Button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  )
}

