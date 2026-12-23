import {
  ApartmentOutlined, ArrowRightOutlined, CheckCircleOutlined, ClockCircleOutlined, CloudOutlined,
  DatabaseOutlined, ExclamationCircleOutlined, FileTextOutlined, FieldTimeOutlined, MessageOutlined, SendOutlined,
} from '@ant-design/icons'
import { Alert, Button, Input, Spin } from 'antd'
import { Fragment, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, askAgents, type AgentCard, type AgentStep, type ChatHistoryEntry, type ChatResult, type Evidence } from '../api'
import { formatTime } from '../format'
import { VideoEvidenceLink } from './VideoEvidenceLink'
import { WeatherAttributions } from './WeatherAttributions'
import './workspace-tools.css'

const prompts = [
  '园区动物状态与天气如何？今天还有哪些巡检未完成？',
  '犀牛有什么生活习性？',
  '明天园区天气如何？',
  '今天有哪些饲养任务还未完成？',
]

const icons = { coordinator: ApartmentOutlined, animals: FileTextOutlined, weather: CloudOutlined, tasks: FieldTimeOutlined }
const statusLabels = { running: '处理中', completed: '已完成', error: '处理失败' }
const modeLabels = { llm: '模型模式', hybrid: '部分规则回退', rules: '规则模式' }
const answerModeLabels = { llm: '模型生成', rule_based: '按规则整理' }
const stageLabels = { routing: '理解问题与分派', query: '查询记录', review: '交叉复核', recheck: '补查记录', synthesis: '撰写答复' }

function stepKey(step: AgentStep) {
  return `${step.agent_id}:${step.stage ?? ''}:${step.round ?? ''}`
}

interface Turn {
  question: string
  result?: ChatResult
  error?: string
  created_at?: string
}

const sessionKey = 'zoo-operations.chat-session'

function browserChatSession() {
  const newId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
  try {
    const saved = localStorage.getItem(sessionKey)
    if (saved && /^[0-9a-f]{32}$/.test(saved)) return saved
    localStorage.setItem(sessionKey, newId)
  } catch {
    // The current tab can still use history when storage is unavailable.
  }
  return newId
}

function inlineAnswer(text: string) {
  return text.split(/(\*\*[^*\n]+\*\*)/).map((part, index) =>
    part.startsWith('**') && part.endsWith('**') && part.length > 4
      ? <strong key={index}>{part.slice(2, -2)}</strong>
      : part,
  )
}

function AnswerBody({ text }: { text: string }) {
  return (
    <div className="answer-text">
      {text.trim().split(/\n\s*\n/).map((block, index) => {
        const lines = block.split('\n')
        const heading = lines[0].match(/^\*\*(.+)\*\*$/)?.[1]
        const body = heading ? lines.slice(1) : lines
        return <div className="answer-section" key={index}>
          {heading && <h3>{heading}</h3>}
          {body.map((line, lineIndex) => line.startsWith('- ')
            ? <p className="answer-item" key={lineIndex}><span aria-hidden="true">•</span>{inlineAnswer(line.slice(2))}</p>
            : <p key={lineIndex}>{inlineAnswer(line)}</p>)}
        </div>
      })}
    </div>
  )
}

function EvidenceLink({ source }: { source: Evidence }) {
  if (source.type === 'video_review' && source.video_evidence) {
    return <VideoEvidenceLink evidence={source.video_evidence} className="evidence-link" />
  }
  const destination = source.type === 'animal' ? `/animals?animal=${encodeURIComponent(source.id)}`
    : source.type === 'observation' ? `/animals?observation=${encodeURIComponent(source.id)}`
    : source.type === 'task' ? `/tasks?task=${encodeURIComponent(source.id)}`
    : source.type === 'enclosure' || source.type === 'weather' ? '/environment'
    : null
  const contents = <><DatabaseOutlined /><span>{source.label}</span>{source.timestamp && <small>{formatTime(source.timestamp, true)}</small>}</>
  return destination ? <Link className="evidence-link" to={destination}
    state={source.video_evidence ? { fromVideoReview: true } : undefined}>{contents}</Link>
    : <span className="evidence-link">{contents}</span>
}

function EvidenceList({ sources }: { sources: Evidence[] }) {
  const citedReviews = new Set(sources.flatMap((source) =>
    source.type === 'video_review' && source.video_evidence ? [source.video_evidence.review_id] : [],
  ))
  return <div className="evidence-list">{sources.map((source) => {
    const attached = source.video_evidence
    const showVideo = attached && !citedReviews.has(attached.review_id)
    if (showVideo) citedReviews.add(attached.review_id)
    return <Fragment key={`${source.type}:${source.id}`}>
      <EvidenceLink source={source} />
      {showVideo && <VideoEvidenceLink evidence={attached} className="evidence-link" />}
    </Fragment>
  })}</div>
}

function CollaborationPanel({ agents, steps, busy, result, error }: {
  agents: AgentCard[]
  steps: AgentStep[]
  busy: boolean
  result?: ChatResult
  error: string
}) {
  const contextTurns = result?.context_turns
  const rounds = result?.collaboration_rounds
  return (
    <aside className="panel collaboration" aria-label="本轮协作过程" aria-busy={busy}>
      <div className="tool-panel-title"><ApartmentOutlined /><h2>智能体协作</h2></div>
      {(typeof contextTurns === 'number' || typeof rounds === 'number') && <ul className="collaboration-stats tool-muted">
        {typeof contextTurns === 'number' && <li>读入历史对话 {contextTurns} 轮</li>}
        {typeof rounds === 'number' && <li>交叉复核 {rounds} 轮</li>}
      </ul>}
      {steps.length > 0 ? <ol className="step-list">
        {steps.map((step) => {
          const Icon = icons[step.agent_id as keyof typeof icons] ?? ApartmentOutlined
          return <li key={stepKey(step)}>
            <span className="agent-icon"><Icon /></span>
            <div className="step-content">
              <div className="step-heading"><strong>{step.name}</strong><span className={`step-status step-${step.status}`}>
                {step.status === 'completed' ? <CheckCircleOutlined /> : step.status === 'error' ? <ExclamationCircleOutlined /> : <ClockCircleOutlined />}
                {statusLabels[step.status]}
              </span></div>
              {step.stage && <small className="step-stage">{stageLabels[step.stage]}
                {!!step.round && ` · 第 ${step.round} 轮`}
              </small>}
              {step.summary && <p>{step.summary}</p>}
              {step.status !== 'running' && typeof step.duration_ms === 'number' && <small>{Math.round(step.duration_ms)} ms</small>}
            </div>
          </li>
        })}
      </ol> : busy ? <p className="tool-muted collaboration-intro">正在等待处理进度。</p> : <>
        <p className="tool-muted collaboration-intro">发出问题后，此处会显示实际调用的智能体。</p>
        {error && <p className="tool-muted collaboration-intro">{error}</p>}
        <ul className="agent-list">
          {agents.map((agent) => {
            const Icon = icons[agent.id as keyof typeof icons] ?? ApartmentOutlined
            return <li key={agent.id}><span className="agent-icon"><Icon /></span><div><strong>{agent.name}</strong><p>{agent.description}</p></div></li>
          })}
        </ul>
      </>}
    </aside>
  )
}

export default function ChatPage({ active }: { active: boolean }) {
  const [agents, setAgents] = useState<AgentCard[]>([])
  const [agentError, setAgentError] = useState('')
  const [message, setMessage] = useState('')
  const [turns, setTurns] = useState<Turn[]>([])
  const [steps, setSteps] = useState<AgentStep[]>([])
  const [busy, setBusy] = useState(false)
  const [sessionId] = useState(browserChatSession)
  const [historyState, setHistoryState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [historyAttempt, setHistoryAttempt] = useState(0)
  const request = useRef<AbortController | null>(null)
  const bottom = useRef<HTMLDivElement>(null)
  const currentResult = turns.at(-1)?.result

  useEffect(() => {
    const abort = new AbortController()
    api<AgentCard[]>('/api/agents', { signal: abort.signal }).then(setAgents).catch(() => {
      if (!abort.signal.aborted) setAgentError('暂时无法获取智能体列表。')
    })
    return () => { abort.abort(); request.current?.abort() }
  }, [])

  useEffect(() => {
    const abort = new AbortController()
    api<ChatHistoryEntry[]>(`/api/chat/history?session_id=${encodeURIComponent(sessionId)}`, { signal: abort.signal })
      .then((history) => {
        if (abort.signal.aborted) return
        setTurns(history)
        setSteps(history.at(-1)?.result.steps ?? [])
        setHistoryState('ready')
      })
      .catch(() => { if (!abort.signal.aborted) setHistoryState('error') })
    return () => abort.abort()
  }, [sessionId, historyAttempt])

  useEffect(() => {
    if (active) bottom.current?.scrollIntoView({ block: 'nearest' })
  }, [active, turns])

  async function send(question: string) {
    const text = question.trim()
    if (!text || request.current || historyState !== 'ready') return
    const controller = new AbortController()
    request.current = controller
    setMessage('')
    setBusy(true)
    setSteps([])
    setTurns((previous) => [...previous, { question: text }])

    function finish(turn: Turn) {
      setTurns((previous) => [...previous.slice(0, -1), turn])
    }

    try {
      const result = await askAgents(text, sessionId, (step) => {
        setSteps((previous) => {
          const key = stepKey(step)
          const index = previous.findIndex((item) => stepKey(item) === key)
          if (index < 0) return [...previous, step]
          return previous.map((item, position) => position === index ? step : item)
        })
      }, controller.signal)
      setSteps(result.steps)
      finish({ question: text, result, created_at: new Date().toISOString() })
    } catch (cause) {
      if (!controller.signal.aborted) finish({ question: text, error: cause instanceof Error ? cause.message : '问答失败，请重试。' })
    } finally {
      request.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return (
    <>
      <div className="page-heading"><div><h1>智能问答</h1><p>查询园区记录，了解动物习性，也可以问其他问题。</p></div></div>
      <div className="tool-layout">
        <section className="panel conversation" aria-label="园区协作问答">
          <div className="chat-top"><div className="tool-panel-title"><MessageOutlined /><h2>园区协作问答</h2></div>
            {currentResult && <span className="status-pill">{modeLabels[currentResult.mode]}</span>}
          </div>
          <div className="messages" aria-live="polite" aria-busy={busy || historyState === 'loading'}>
            {historyState === 'loading' ? <p className="chat-progress"><Spin size="small" /> 正在读取历史对话</p>
              : historyState === 'error' ? <Alert title="无法读取历史对话" showIcon type="warning"
                action={<Button size="small" onClick={() => { setHistoryState('loading'); setHistoryAttempt((value) => value + 1) }}>重试</Button>} />
              : turns.length === 0 ? (
              <div className="chat-welcome">
                <span className="welcome-icon"><MessageOutlined /></span><h3>你想了解什么？</h3>
                <div className="prompt-list" aria-label="推荐问题">
                  {prompts.map((prompt) => <button type="button" key={prompt} onClick={() => void send(prompt)}>{prompt}<ArrowRightOutlined /></button>)}
                </div>
              </div>
            ) : turns.map((turn, index) => (
              <article className="chat-turn" key={index}>
                {turn.created_at && <time className="chat-turn-time" dateTime={turn.created_at}>{formatTime(turn.created_at, true)}</time>}
                <p className="chat-question">{turn.question}</p>
                {turn.error && <Alert title="问答未完成" description={turn.error} showIcon type="error"
                  action={<Button size="small" disabled={busy} onClick={() => void send(turn.question)}>重试</Button>} />}
                {turn.result && <div className="chat-answer">
                  <div className="reply-heading">
                    <span className="reply-label"><ApartmentOutlined /> 答复</span>
                    {turn.result.answer_mode && <span className="reply-mode">{answerModeLabels[turn.result.answer_mode]}</span>}
                  </div>
                  <AnswerBody text={turn.result.answer} />
                  {turn.result.sources.length > 0 && <details className="evidence-box" open>
                    <summary>数据来源（{turn.result.sources.length}）</summary>
                    <EvidenceList sources={turn.result.sources} />
                    <WeatherAttributions values={[...new Set(turn.result.sources.flatMap((source) => source.attributions ?? []))]} />
                  </details>}
                </div>}
                {!turn.result && !turn.error && <p className="chat-progress"><Spin size="small" /> 正在处理问题</p>}
              </article>
            ))}
            <div ref={bottom} />
          </div>
          <form className="composer" onSubmit={(event) => { event.preventDefault(); void send(message) }}>
            <Input.TextArea aria-label="输入问题" placeholder="输入问题或接着追问，按 Enter 发送"
              autoSize={{ minRows: 1, maxRows: 4 }} maxLength={300} value={message} onChange={(event) => setMessage(event.target.value)}
              onPressEnter={(event) => {
                if (!event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(message) }
              }} />
            <Button htmlType="submit" type="primary" icon={<SendOutlined />} disabled={!message.trim() || busy || historyState !== 'ready'}>发送</Button>
          </form>
        </section>
        <CollaborationPanel agents={agents} steps={steps} busy={busy} result={currentResult} error={agentError} />
      </div>
    </>
  )
}
