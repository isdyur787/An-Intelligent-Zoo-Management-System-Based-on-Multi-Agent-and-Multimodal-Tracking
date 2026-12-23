import {
  ArrowRightOutlined, BellOutlined, CheckCircleOutlined, ClockCircleOutlined, FieldTimeOutlined,
  GlobalOutlined, ReloadOutlined, WarningOutlined,
} from '@ant-design/icons'
import { Alert, App, Button, Input, Spin } from 'antd'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, type ZooAlert, type ZooAlertKind, type ZooAlertStatus } from '../api'
import { formatDate, formatTime } from '../format'
import InspectionDispatch, { type InspectionFields } from './InspectionDispatch'
import './alerts.css'

const kinds: Record<ZooAlertKind, string> = { temperature: '温度异常', overdue_task: '任务逾期' }

const statuses = {
  open: { label: '待确认', Icon: BellOutlined },
  acknowledged: { label: '处理中', Icon: ClockCircleOutlined },
  resolved: { label: '已恢复', Icon: CheckCircleOutlined },
} satisfies Record<ZooAlertStatus, { label: string; Icon: typeof BellOutlined }>

const statusOrder: ZooAlertStatus[] = ['open', 'acknowledged', 'resolved']
const noteLimit = 500

function AlertStatus({ status }: { status: ZooAlertStatus }) {
  return <span className={`alerts-status alerts-${status}`}><i aria-hidden="true" />{statuses[status].label}</span>
}

function AlertTime({ timestamp, full = false }: { timestamp: string; full?: boolean }) {
  return <time dateTime={timestamp}>{full && `${formatDate(timestamp)} `}{formatTime(timestamp, !full)}</time>
}

function AlertDetail({ alert, saving, onAcknowledge, onCreateInspection }: {
  alert: ZooAlert
  saving: boolean
  onAcknowledge: (alert: ZooAlert, note: string) => Promise<void>
  onCreateInspection: (alert: ZooAlert, fields: InspectionFields) => Promise<void>
}) {
  const [note, setNote] = useState('')

  return (
    <aside className="panel alerts-detail" aria-label="告警详情">
      <div className="alerts-detail-head">
        <span className={`alerts-severity alerts-${alert.severity}`}>{kinds[alert.type]}</span>
        <AlertStatus status={alert.status} />
      </div>
      <h2>{alert.title}</h2>
      {alert.status === 'resolved' && <span className="alerts-record-label">恢复前记录</span>}
      <p className="alerts-detail-description">{alert.detail}</p>
      <div className="alerts-links" aria-label="关联记录">
        <Link to={`/map?enclosure=${encodeURIComponent(alert.enclosure_id)}`} state={{ fromAlert: true }}><GlobalOutlined /> {alert.enclosure_name} <ArrowRightOutlined /></Link>
        {alert.task_id && <Link to={`/tasks?task=${encodeURIComponent(alert.task_id)}`} state={{ fromAlert: true }}><FieldTimeOutlined /> 查看原任务 <ArrowRightOutlined /></Link>}
      </div>
      <InspectionDispatch alert={alert} busy={saving} onCreate={(fields) => onCreateInspection(alert, fields)} />

      <h3 className="alerts-history-heading">处理记录</h3>
      <ol className="alerts-history">
        <li>
          <div><strong>告警触发</strong><AlertTime timestamp={alert.triggered_at} full /></div>
        </li>
        {alert.acknowledged_at && <li>
          <div><strong>已确认</strong><AlertTime timestamp={alert.acknowledged_at} full /></div>
          {alert.acknowledgement_note && <p>{alert.acknowledgement_note}</p>}
        </li>}
        {alert.resolved_at && <li>
          <div><strong>告警恢复</strong><AlertTime timestamp={alert.resolved_at} full /></div>
        </li>}
      </ol>

      {alert.status === 'open' && <form className="alerts-acknowledge" onSubmit={(event) => {
        event.preventDefault()
        void onAcknowledge(alert, note.trim())
      }}>
        <label htmlFor="alerts-ack-note">处理备注 <small>可选</small></label>
        <Input.TextArea id="alerts-ack-note" placeholder="例如，已通知饲养员复查" value={note} onChange={(event) => setNote(event.target.value)}
          autoSize={{ minRows: 2, maxRows: 5 }} maxLength={noteLimit} disabled={saving} />
        <Button htmlType="submit" type="primary" icon={<CheckCircleOutlined />} loading={saving}>确认告警</Button>
      </form>}
    </aside>
  )
}

export default function AlertsPage() {
  const { message } = App.useApp()
  const [params] = useSearchParams()
  const [alerts, setAlerts] = useState<ZooAlert[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [status, setStatus] = useState<ZooAlertStatus | 'all'>('all')
  const [kind, setKind] = useState<ZooAlertKind | 'all'>('all')
  const [selectedId, setSelectedId] = useState(() => params.get('alert'))
  const [savingId, setSavingId] = useState<string | null>(null)
  const refreshRequest = useRef<AbortController | null>(null)
  const saveRequest = useRef<AbortController | null>(null)

  const refreshAlerts = useCallback(async () => {
    if (refreshRequest.current || saveRequest.current) return
    const request = new AbortController()
    refreshRequest.current = request
    setLoading(true)
    try {
      const next = await api<ZooAlert[]>('/api/alerts', { signal: request.signal })
      if (request.signal.aborted) return
      setAlerts(next)
      setLoadError('')
    } catch (cause) {
      if (!request.signal.aborted) setLoadError(cause instanceof Error ? cause.message : '连接告警服务失败。')
    } finally {
      if (refreshRequest.current === request) {
        refreshRequest.current = null
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    void refreshAlerts()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshAlerts()
    }, 60_000)
    return () => {
      window.clearInterval(timer)
      refreshRequest.current?.abort()
      refreshRequest.current = null
      saveRequest.current?.abort()
      saveRequest.current = null
    }
  }, [refreshAlerts])

  async function writeAlert(alert: ZooAlert, action: { suffix?: string; method: 'PATCH' | 'POST'; fields: object }) {
    if (saveRequest.current) throw new Error('告警正在更新，请稍候。')
    const request = new AbortController()
    saveRequest.current = request
    setSavingId(alert.id)
    if (refreshRequest.current) {
      refreshRequest.current.abort()
      refreshRequest.current = null
      setLoading(false)
    }
    try {
      const updated = await api<ZooAlert>(`/api/alerts/${encodeURIComponent(alert.id)}${action.suffix ?? ''}`, {
        method: action.method, body: JSON.stringify(action.fields), signal: request.signal,
      })
      if (request.signal.aborted) return null
      setAlerts((current) => current?.map((item) => item.id === updated.id ? updated : item) ?? null)
      return updated
    } catch (cause) {
      if (request.signal.aborted) return null
      throw cause
    } finally {
      if (saveRequest.current === request) {
        saveRequest.current = null
        setSavingId(null)
        void refreshAlerts()
      }
    }
  }

  async function acknowledge(alert: ZooAlert, note: string) {
    try {
      const updated = await writeAlert(alert, { method: 'PATCH', fields: note ? { note } : {} })
      if (updated) void message.success('告警已确认')
    } catch (cause) {
      void message.error(cause instanceof Error ? cause.message : '确认失败，请重试。')
    }
  }

  async function createInspection(alert: ZooAlert, fields: InspectionFields) {
    const updated = await writeAlert(alert, { method: 'POST', suffix: '/inspection-task', fields })
    if (!updated) return
    setSelectedId(updated.id)
    setStatus((current) => current !== 'all' && current !== updated.status ? 'all' : current)
    void message.success('巡检任务已创建')
  }

  const counts = { open: 0, acknowledged: 0, resolved: 0 }
  for (const alert of alerts ?? []) counts[alert.status] += 1
  const filtered = (alerts ?? []).filter((alert) => (status === 'all' || alert.status === status) && (kind === 'all' || alert.type === kind))
  const selected = filtered.find((alert) => alert.id === selectedId) ?? filtered[0]
  const hasFilter = status !== 'all' || kind !== 'all'

  return (
    <div className="alerts-page">
      <div className="page-heading">
        <div><h1>异常告警中心</h1><p>核查馆舍温度异常和逾期任务，记录处理进展。</p></div>
        <Button icon={<ReloadOutlined />} loading={loading} disabled={Boolean(savingId)} onClick={() => void refreshAlerts()}>刷新</Button>
      </div>

      {loadError && <Alert className="alerts-load-error" type={alerts ? 'warning' : 'error'} showIcon title={alerts ? '告警更新失败' : '告警加载失败'}
        description={loadError} action={<Button size="small" onClick={() => void refreshAlerts()}>重试</Button>} />}
      {!alerts && loading && <div className="panel alerts-empty" role="status"><Spin /><p>正在加载告警</p></div>}

      {alerts && <>
        <div className="alerts-summary" aria-label="按告警状态筛选">
          {statusOrder.map((state) => {
            const { Icon, label } = statuses[state]
            return <button key={state} type="button" className={`panel alerts-summary-button alerts-${state}`} aria-pressed={status === state}
              onClick={() => setStatus(status === state ? 'all' : state)}>
              <span className="alerts-summary-icon"><Icon /></span>
              <span className="alerts-summary-text"><span>{label}</span><strong>{counts[state]}</strong></span>
            </button>
          })}
        </div>

        <div className={`alerts-workspace${selected ? ' alerts-with-detail' : ''}`}>
          <section className="panel alerts-list-panel" aria-labelledby="alerts-list-heading" aria-busy={loading}>
            <div className="alerts-list-toolbar">
              <div className="alerts-list-title"><h2 id="alerts-list-heading">告警列表</h2><span>{filtered.length} 条</span></div>
              <div className="alerts-filters">
                {hasFilter && <button type="button" className="alerts-clear" onClick={() => { setStatus('all'); setKind('all') }}>清除筛选</button>}
                <select aria-label="告警类别" value={kind} onChange={(event) => setKind(event.target.value as ZooAlertKind | 'all')}>
                  <option value="all">全部类别</option>
                  <option value="temperature">{kinds.temperature}</option>
                  <option value="overdue_task">{kinds.overdue_task}</option>
                </select>
              </div>
            </div>

            {filtered.length === 0 ? <div className="alerts-empty" role="status">
              <span className="alerts-empty-icon"><BellOutlined /></span>
              <p>{hasFilter ? '没有符合条件的告警' : '暂无告警记录'}</p>
              {hasFilter && <span>可清除筛选以查看其他告警。</span>}
            </div> : <>
              <div className="alerts-list-columns" aria-hidden="true"><span>告警</span><span>状态</span><span>触发时间</span></div>
              <ul className="alerts-list">
                {filtered.map((alert) => <li key={alert.id}>
                  <button type="button" className="alerts-row" aria-pressed={selected?.id === alert.id} onClick={() => setSelectedId(alert.id)}>
                    <span className="alerts-row-main">
                      <span className={`alerts-row-icon alerts-${alert.severity}`}>{alert.severity === 'critical' ? <WarningOutlined /> : <FieldTimeOutlined />}</span>
                      <span className="alerts-row-text"><strong>{alert.title}</strong><small>{alert.enclosure_name} · {kinds[alert.type]}</small></span>
                    </span>
                    <AlertStatus status={alert.status} />
                    <span className="alerts-row-time"><AlertTime timestamp={alert.triggered_at} /></span>
                  </button>
                </li>)}
              </ul>
            </>}
          </section>
          {selected && <AlertDetail key={selected.id} alert={selected} saving={Boolean(savingId)} onAcknowledge={acknowledge} onCreateInspection={createInspection} />}
        </div>
      </>}
    </div>
  )
}
