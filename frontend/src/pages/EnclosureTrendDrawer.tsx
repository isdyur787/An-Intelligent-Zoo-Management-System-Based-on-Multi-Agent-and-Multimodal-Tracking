import { DownloadOutlined, EditOutlined, ExportOutlined } from '@ant-design/icons'
import { Alert, App, Button, Drawer, Form, Input, InputNumber, Modal, Segmented, Select, Spin } from 'antd'
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, type Enclosure, type EnclosureMeasurement, type EnclosureTrend, type TemperatureRange, type TrendWindow } from '../api'
import { formatDate, formatTime, shanghaiDate } from '../format'
import EnclosureCharts from './EnclosureCharts'
import { buildEnclosureTrendCsv, compareInspectionReadings, findOutOfRangeRuns, type OutOfRangeRun } from './enclosureTrendAnalysis'
import './enclosure-trend.css'

const humidityDefault: TemperatureRange = { min: 40, max: 80 }
const metrics = ['temperature', 'humidity'] as const
const metricNames = { temperature: '温度', humidity: '湿度' }
const units = { temperature: '°C', humidity: '%' }
type Metric = typeof metrics[number]

function reportTime(value: string) {
  return `${formatDate(value)} ${formatTime(value)}`
}

function numeric(value: number) {
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 3 })
}

function downloadCsv(name: string, period: TrendWindow, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `${name.replace(/[<>:"/\\|?*]/g, '_')}-温湿度-${period}.csv`
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

type MeasurementFields = {
  measured_at: string
  measurement_point: string
  temperature: number | null
  humidity: number | null
}

function RecordMeasurement({ enclosure, onClose, onSaved }: { enclosure: Enclosure; onClose: () => void; onSaved: () => void }) {
  const [form] = Form.useForm<MeasurementFields>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const now = new Date().toISOString()

  async function save(fields: MeasurementFields) {
    const recordedAt = new Date(`${fields.measured_at}+08:00`)
    const temperature = fields.temperature ?? null
    const humidity = fields.humidity ?? null
    if (temperature === null && humidity === null) {
      setError('请至少填写一项读数。')
      return
    }
    if (Number.isNaN(recordedAt.getTime()) || recordedAt.getTime() > Date.now()) {
      setError('请选择当前或更早的测量时间。')
      return
    }
    setSaving(true)
    setError('')
    try {
      await api<Enclosure>(`/api/enclosures/${encodeURIComponent(enclosure.id)}/measurements`, {
        method: 'POST', body: JSON.stringify({
          measured_at: recordedAt.toISOString(), temperature, humidity,
          measurement_point: fields.measurement_point?.trim() || null,
        }),
      })
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '读数保存失败，请重试。')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal title="录入馆舍读数" open onCancel={() => { if (!saving) onClose() }} onOk={() => form.submit()}
      okText="保存读数" cancelText="取消" confirmLoading={saving} closable={!saving} mask={{ closable: !saving }} keyboard={!saving}>
      <Form<MeasurementFields> form={form} layout="vertical" className="trend-reading-form" onFinish={save} disabled={saving}
        initialValues={{ measured_at: `${shanghaiDate(now)}T${formatTime(now)}`, measurement_point: enclosure.measurement_point ?? '' }}>
        {error && <Alert type="error" showIcon title={error} />}
        <Form.Item label="测量时间（北京时间）" name="measured_at" rules={[{ required: true, message: '请选择测量时间。' }]}>
          <Input type="datetime-local" id="trend-measured-at" />
        </Form.Item>
        <Form.Item label="测点" name="measurement_point"><Input maxLength={120} /></Form.Item>
        <div className="trend-reading-fields">
          <Form.Item label="温度（°C）" name="temperature"><InputNumber id="trend-temperature" /></Form.Item>
          <Form.Item label="湿度（%）" name="humidity"
            rules={[{ type: 'number', min: 0, max: 100, message: '请输入 0–100 的湿度。' }]}>
            <InputNumber id="trend-humidity" min={0} max={100} />
          </Form.Item>
        </div>
      </Form>
    </Modal>
  )
}

function LimitPeriods({ runs }: { runs: OutOfRangeRun[] }) {
  return (
    <section className="trend-section" aria-labelledby="trend-limit-title">
      <div className="trend-section-heading"><h3 id="trend-limit-title">超限时段</h3><span>{runs.length} 段</span></div>
      <p className="trend-muted">连续超限读数间隔不超过 60 分钟时合并。起止时间取实际记录。</p>
      {runs.length === 0 ? <p className="trend-empty-line">所选时段暂无超限记录。</p> : (
        <div className="trend-limit-list" tabIndex={0} aria-label="超限时段列表">
          <ul>
            {runs.map((run) => <li key={`${run.metric}:${run.direction}:${run.measurement_point}:${run.started_at}`}>
              <div><strong>{metricNames[run.metric]}{run.direction === 'high' ? '偏高' : '偏低'}</strong><span>{run.measurement_point || '未登记测点'} · {run.count} 条</span></div>
              <div><time dateTime={run.started_at}>{formatTime(run.started_at, true)}</time>
                {run.started_at !== run.ended_at && <> 至 <time dateTime={run.ended_at}>{formatTime(run.ended_at, true)}</time></>}</div>
              <span className="trend-outlier">{numeric(run.extreme)}{units[run.metric]}</span>
            </li>)}
          </ul>
        </div>
      )}
    </section>
  )
}

function ComparisonReading({ measurement, metric }: { measurement: EnclosureMeasurement | null; metric: Metric }) {
  const value = measurement?.[metric]
  if (!measurement || value == null) return <span className="trend-muted">暂无读数</span>
  return <div className="trend-comparison-reading">
    <strong>{numeric(value)}{units[metric]}</strong>
    <time dateTime={measurement.measured_at}>{formatTime(measurement.measured_at, true)}</time>
    <span>{measurement.measurement_point || '未登记测点'}</span>
  </div>
}

export default function EnclosureTrendDrawer({ enclosure, onClose, onRecord }: {
  enclosure: Enclosure; onClose: () => void; onRecord: () => Promise<void>
}) {
  const { message } = App.useApp()
  const [period, setPeriod] = useState<TrendWindow>('7d')
  const [trend, setTrend] = useState<EnclosureTrend | null>(null)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [recording, setRecording] = useState(false)
  const [inspectionId, setInspectionId] = useState('')
  const [humidityRange, setHumidityRange] = useState(humidityDefault)
  const [humidityMin, setHumidityMin] = useState<number | null>(humidityDefault.min)
  const [humidityMax, setHumidityMax] = useState<number | null>(humidityDefault.max)

  useEffect(() => {
    const request = new AbortController()
    const url = `/api/enclosures/${encodeURIComponent(enclosure.id)}/trend?window=${period}`
    let inFlight = false

    async function load(initial = false) {
      if (inFlight) return
      inFlight = true
      try {
        const data = await api<EnclosureTrend>(url, { signal: request.signal })
        if (!request.signal.aborted) {
          setTrend(data)
          setError('')
        }
      } catch (cause) {
        if (initial && !request.signal.aborted) setError(cause instanceof Error ? cause.message : '温湿度记录加载失败。')
      } finally {
        inFlight = false
      }
    }

    function refreshIfVisible() {
      if (document.visibilityState === 'visible') void load()
    }

    setTrend(null)
    setError('')
    void load(true)
    const timer = window.setInterval(refreshIfVisible, 60_000)
    window.addEventListener('focus', refreshIfVisible)
    return () => {
      request.abort()
      window.clearInterval(timer)
      window.removeEventListener('focus', refreshIfVisible)
    }
  }, [enclosure.id, reload, period])

  const completedInspections = trend?.inspections ?? []
  const inspection = completedInspections.find((item) => item.id === inspectionId) ?? completedInspections.at(-1)
  const runs = useMemo(() => trend ? findOutOfRangeRuns(trend.measurements, trend.temperature_range, humidityRange) : [], [trend, humidityRange])
  const comparison = useMemo(() => trend && inspection ? compareInspectionReadings(trend.measurements, inspection.completed_at) : null, [trend, inspection])
  const validHumidityRange = humidityMin !== null && humidityMax !== null && humidityMin >= 0 && humidityMax <= 100 && humidityMin < humidityMax

  function savedReading() {
    setRecording(false)
    setReload((value) => value + 1)
    void message.success('读数已保存')
    void onRecord().catch(() => undefined)
  }

  return (
    <Drawer open onClose={onClose} title={`${enclosure.name} · 温湿度趋势`} size="min(100%, 1030px)" className="enclosure-trend-drawer">
      <div className="trend-page">
        <div className="trend-toolbar">
          <Segmented<TrendWindow> aria-label="趋势时间范围" value={period} onChange={(value) => {
            if (value !== period) {
              setTrend(null)
              setPeriod(value)
            }
          }} options={[{ label: '近 24 小时', value: '24h' }, { label: '近 7 天', value: '7d' }]} />
          <div className="trend-actions">
            <Button icon={<EditOutlined />} onClick={() => setRecording(true)}>录入读数</Button>
            <Button icon={<DownloadOutlined />} disabled={!trend?.measurements.length}
              onClick={() => { if (trend) downloadCsv(enclosure.name, period, buildEnclosureTrendCsv(trend, humidityRange, inspection ?? null)) }}>导出 CSV</Button>
          </div>
        </div>

        {error ? <Alert type="error" showIcon title="无法加载馆舍记录" description={error}
          action={<Button size="small" onClick={() => setReload((value) => value + 1)}>重试</Button>} />
          : !trend ? <div className="trend-loading" role="status"><Spin /> 正在读取温湿度记录</div> : <>
            <div className="trend-metadata">
              <span>{formatTime(trend.start_at, true)} 至 {formatTime(trend.end_at, true)} · {trend.measurements.length} 条读数</span>
              <form className="trend-reference" onSubmit={(event) => {
                event.preventDefault()
                if (validHumidityRange) setHumidityRange({ min: humidityMin, max: humidityMax })
              }}>
                <span>湿度参考（%）</span>
                <InputNumber size="small" aria-label="湿度参考下限" min={0} max={100} value={humidityMin} onChange={setHumidityMin} controls={false} />
                <span aria-hidden="true">–</span>
                <InputNumber size="small" aria-label="湿度参考上限" min={0} max={100} value={humidityMax} onChange={setHumidityMax} controls={false} />
                <Button size="small" htmlType="submit" disabled={!validHumidityRange || (humidityMin === humidityRange.min && humidityMax === humidityRange.max)}>应用</Button>
              </form>
            </div>
            {!trend.measurements.length && <Alert type="info" showIcon title="所选时段暂无读数" description="可切换到近 7 天，或录入已测量的读数。" />}
            {trend.measurements.length > 0 && <EnclosureCharts measurements={trend.measurements} startAt={trend.start_at} endAt={trend.end_at}
              temperatureRange={trend.temperature_range} humidityRange={humidityRange} inspectionAt={inspection?.completed_at} />}

            <div className="trend-analysis">
              <LimitPeriods runs={runs} />
              <section className="trend-section" aria-labelledby="trend-comparison-title">
                <div className="trend-section-heading"><h3 id="trend-comparison-title">巡检前后对比</h3></div>
                {inspection && comparison ? <>
                  <Select aria-label="选择已完成巡检" value={inspection.id} onChange={setInspectionId} className="trend-inspection-select"
                    options={[...completedInspections].reverse().map((item) => ({ value: item.id, label: `${item.title} · ${formatTime(item.completed_at, true)}` }))} />
                  <div className="trend-inspection-meta">
                    <span>完成于 <time dateTime={inspection.completed_at}>{reportTime(inspection.completed_at)}</time></span>
                    <Link to={`/tasks?task=${encodeURIComponent(inspection.id)}`} state={{ fromAlert: true }}>查看任务 <ExportOutlined /></Link>
                  </div>
                  <div className="trend-comparison-scroll">
                    <table className="trend-comparison-table">
                      <thead><tr><th scope="col">指标</th><th scope="col">巡检前</th><th scope="col">巡检后</th><th scope="col">变化</th></tr></thead>
                      <tbody>{metrics.map((metric) => {
                        const { before, after, delta } = comparison[metric]
                        const deltaUnit = metric === 'humidity' ? ' 个百分点' : units.temperature
                        return <tr key={metric}><th scope="row">{metricNames[metric]}</th>
                          <td><ComparisonReading measurement={before} metric={metric} /></td>
                          <td><ComparisonReading measurement={after} metric={metric} /></td>
                          <td>{delta === null ? <span className="trend-muted">—</span> : `${delta > 0 ? '+' : ''}${numeric(delta)}${deltaUnit}`}</td>
                        </tr>
                      })}</tbody>
                    </table>
                  </div>
                  <p className="trend-muted">按完成时间查找所选时段的相邻读数。同一测点有前后记录时计算变化。</p>
                </> : <p className="trend-empty-line">所选时段暂无带完成时间的巡检记录。</p>}
              </section>
            </div>
          </>}
      </div>
      {recording && <RecordMeasurement enclosure={enclosure} onClose={() => setRecording(false)} onSaved={savedReading} />}
    </Drawer>
  )
}
