import { useState, type ReactNode } from 'react'
import { CloudOutlined, SunOutlined, ThunderboltOutlined } from '@ant-design/icons'
import { Alert, App, Button, Drawer, Form, Input, Modal, Select, Table, type TableColumnsType } from 'antd'
import { Link, useSearchParams, type SetURLSearchParams } from 'react-router-dom'
import { api, type Animal, type Enclosure, type Observation, type Overview, type Task, type Weather } from '../api'
import { VideoEvidenceLink } from './VideoEvidenceLink'
import { splitWeatherAttributions, WeatherAttributions, WeatherSource } from './WeatherAttributions'
import './operations.css'

type OperationsProps = { data: Overview; onRefresh: () => Promise<void> }

const animalStatus = {
  normal: '正常',
  attention: '需关注',
  observation: '观察中',
} satisfies Record<Animal['status'], string>

const taskKinds = { feeding: '饲养', inspection: '巡检' } satisfies Record<Task['kind'], string>
const taskStatus = { pending: '待完成', completed: '已完成' } satisfies Record<Task['status'], string>
const sexLabels: Record<string, string> = { male: '雄性', female: '雌性' }
const observationKinds: Record<string, string> = { health: '健康观察', behavior: '行为观察', feeding: '采食观察', inspection: '巡检记录' }

const observedTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

const forecastDay = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: 'numeric',
  day: 'numeric',
  weekday: 'short',
})

function formatTime(value: string | null | undefined) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : observedTime.format(date)
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : '请求失败，请重试。'
}

function PageHeading({ title, detail, action }: { title: string; detail: string; action?: ReactNode }) {
  return (
    <header className="ops-heading">
      <div>
        <h1>{title}</h1>
        <p>{detail}</p>
      </div>
      {action}
    </header>
  )
}

function StatusTag({ value, label }: { value: string; label: string }) {
  return <span className={`ops-status ops-status-${value}`}>{label}</span>
}

function enclosureOptions(enclosures: Enclosure[]) {
  return enclosures.map(({ id, name }) => ({ value: id, label: name }))
}

function setQueryValue(setParams: SetURLSearchParams, key: string, value?: string) {
  setParams((current) => {
    const next = new URLSearchParams(current)
    if (value) next.set(key, value)
    else next.delete(key)
    return next
  }, { replace: true })
}

const animalStatusOptions = (Object.keys(animalStatus) as Animal['status'][]).map((value) => ({ value, label: animalStatus[value] }))

type ObservationFields = { animal_id: Animal['id']; kind: string; note: string; status?: Animal['status'] }

export function AnimalsPage({ data, onRefresh }: OperationsProps) {
  const { message } = App.useApp()
  const [params, setParams] = useSearchParams()
  const [search, setSearch] = useState('')
  const [enclosure, setEnclosure] = useState<Enclosure['id']>()
  const [formOpen, setFormOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [form] = Form.useForm<ObservationFields>()

  const observationId = params.get('observation')
  const linkedObservation = data.observations.find((observation) => observation.id === observationId)
  const selectedId = params.get('animal') ?? linkedObservation?.animal_id
  const status = animalStatusOptions.find((option) => option.value === params.get('status'))?.value
  const selected = data.animals.find((animal) => animal.id === selectedId)
  const selectedSex = selected?.sex?.trim()
  const observations = data.observations
    .filter((observation) => observation.animal_id === selectedId)
    .sort((first, second) => second.observed_at.localeCompare(first.observed_at))
  const query = search.trim().toLocaleLowerCase()
  const filtered = data.animals.filter((animal) => {
    const searchable = [animal.name, animal.species, animal.id].join(' ').toLocaleLowerCase()
    return searchable.includes(query) && (!enclosure || animal.enclosure_id === enclosure) && (!status || animal.status === status)
  })

  function selectAnimal(animalId?: Animal['id']) {
    setParams((current) => {
      const next = new URLSearchParams(current)
      if (animalId) next.set('animal', animalId)
      else next.delete('animal')
      next.delete('observation')
      return next
    }, { replace: true })
  }

  const columns: TableColumnsType<Animal> = [
    {
      title: '动物名称',
      key: 'name',
      render: (_, animal) => (
        <button className="ops-record-link" type="button" onClick={() => selectAnimal(animal.id)}>
          <strong>{animal.name}</strong>
          <span>{animal.id}</span>
        </button>
      ),
    },
    { title: '物种', dataIndex: 'species' },
    { title: '馆舍', dataIndex: 'enclosure_name' },
    { title: '状态', dataIndex: 'status', render: (value: Animal['status']) => <StatusTag value={value} label={animalStatus[value]} /> },
    { title: '更新时间', dataIndex: 'updated_at', render: formatTime },
    {
      title: '操作',
      key: 'actions',
      align: 'right',
      render: (_, animal) => <Button type="link" aria-label={`查看${animal.name}详情`} onClick={() => selectAnimal(animal.id)}>查看详情</Button>,
    },
  ]

  function openObservation(animalId?: Animal['id']) {
    setError('')
    form.resetFields()
    form.setFieldsValue({ animal_id: animalId, kind: '日常观察' })
    setFormOpen(true)
  }

  async function saveObservation(fields: ObservationFields) {
    setSaving(true)
    setError('')
    try {
      await api('/api/observations', { method: 'POST', body: JSON.stringify({ ...fields, note: fields.note.trim() }) })
      setFormOpen(false)
      message.success('观察记录已保存')
      try {
        await onRefresh()
      } catch {
        message.warning('记录已保存，刷新页面后可查看。')
      }
    } catch (requestError) {
      setError(errorText(requestError))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="ops-page">
      <PageHeading title="动物档案" detail="查看动物基本信息、当前状态和日常观察记录。" action={<Button type="primary" onClick={() => openObservation()}>新增观察记录</Button>} />
      <section className="ops-panel" aria-label="动物台账">
        <div className="ops-toolbar">
          <div className="ops-filters">
            <Input className="ops-search" aria-label="搜索动物" placeholder="搜索名称、物种或编号" value={search} allowClear onChange={(event) => setSearch(event.target.value)} />
            <Select aria-label="按馆舍筛选" placeholder="全部馆舍" value={enclosure} allowClear options={enclosureOptions(data.enclosures)} onChange={setEnclosure} />
            <Select aria-label="按动物状态筛选" placeholder="全部状态" value={status} allowClear options={animalStatusOptions} onChange={(value) => setQueryValue(setParams, 'status', value)} />
          </div>
          <p className="ops-count" aria-live="polite">共 {filtered.length} 只动物</p>
        </div>
        <Table<Animal> rowKey="id" aria-label="动物档案列表" columns={columns} dataSource={filtered} scroll={{ x: 660 }}
          pagination={filtered.length > 8 ? { pageSize: 8, showSizeChanger: false } : false}
          locale={{ emptyText: data.animals.length ? '没有符合条件的动物' : '暂无动物档案' }} />
      </section>

      <Drawer title={selected?.name ?? '动物详情'} open={Boolean(selected)} onClose={() => selectAnimal()} size="min(520px, 100vw)"
        extra={selected && <Button type="primary" onClick={() => openObservation(selected.id)}>添加观察</Button>}>
        {selected && (
          <div className="ops-detail">
            <dl className="ops-detail-grid">
              <div><dt>编号</dt><dd>{selected.id}</dd></div>
              <div><dt>物种</dt><dd>{selected.species}</dd></div>
              <div><dt>馆舍</dt><dd>{selected.enclosure_name}</dd></div>
              <div><dt>性别</dt><dd>{selectedSex ? (sexLabels[selectedSex] ?? selectedSex) : '未登记'}</dd></div>
              <div><dt>当前状态</dt><dd><StatusTag value={selected.status} label={animalStatus[selected.status]} /></dd></div>
              <div><dt>更新时间</dt><dd>{formatTime(selected.updated_at)}</dd></div>
            </dl>
            {selected.notes && <div className="ops-detail-note"><h3>档案备注</h3><p>{selected.notes}</p></div>}
            <div className="ops-observations">
              <h3>观察记录</h3>
              {observations.length ? (
                <ul className="ops-record-list">
                  {observations.map((observation: Observation) => <li key={observation.id} className={observation.id === observationId ? 'ops-linked-record' : undefined}>
                    <div>
                      <strong>{observationKinds[observation.kind] ?? observation.kind}</strong>
                      {!observation.video_evidence && <StatusTag value={observation.status} label={animalStatus[observation.status]} />}
                      <time dateTime={observation.observed_at}>{formatTime(observation.observed_at)}</time>
                    </div>
                    <p>{observation.note}</p>
                    {observation.video_evidence && <VideoEvidenceLink evidence={observation.video_evidence} className="ops-video-evidence" />}
                  </li>)}
                </ul>
              ) : <p className="ops-empty-text">暂未录入观察记录。</p>}
            </div>
          </div>
        )}
      </Drawer>

      <Modal title="新增观察记录" open={formOpen} onCancel={() => setFormOpen(false)} onOk={() => form.submit()} okText="保存记录" cancelText="取消" confirmLoading={saving} zIndex={1200} forceRender>
        <Form form={form} layout="vertical" onFinish={saveObservation} className="ops-form">
          {error && <Alert type="error" showIcon title={error} />}
          <Form.Item name="animal_id" label="动物" rules={[{ required: true, message: '请选择动物' }]}>
            <Select options={data.animals.map((animal) => ({ value: animal.id, label: `${animal.name} · ${animal.species}` }))} placeholder="选择动物" />
          </Form.Item>
          <Form.Item name="kind" label="观察类型" rules={[{ required: true, message: '请选择观察类型' }]}>
            <Select options={['日常观察', '采食观察', '活动观察', '复查记录', '其他'].map((value) => ({ value, label: value }))} />
          </Form.Item>
          <Form.Item name="note" label="观察内容" rules={[{ required: true, whitespace: true, message: '请输入观察内容' }]}>
            <Input.TextArea rows={4} maxLength={1000} showCount placeholder="记录采食、活动或其他观察情况" />
          </Form.Item>
          <Form.Item name="status" label="更新动物状态">
            <Select allowClear options={animalStatusOptions} placeholder="沿用当前状态" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}

const enclosureColumns: TableColumnsType<Enclosure> = [
  {
    title: '馆舍名称',
    key: 'name',
    render: (_, enclosure) => <div className="ops-record-name"><strong>{enclosure.name}</strong><span>{enclosure.id}</span></div>,
  },
  { title: '园区', dataIndex: 'zone' },
  { title: '测点', dataIndex: 'measurement_point', render: (value: Enclosure['measurement_point']) => value?.trim() || '—' },
  { title: '测量温度', dataIndex: 'temperature', render: (value) => value == null ? '—' : `${value} ℃` },
  { title: '相对湿度', dataIndex: 'humidity', render: (value) => value == null ? '—' : `${value}%` },
  { title: '测量时间', dataIndex: 'measured_at', render: formatTime },
]

function WeatherIcon({ condition }: { condition: string }) {
  const Icon = condition.includes('雷') ? ThunderboltOutlined : condition.includes('晴') ? SunOutlined : CloudOutlined
  return <span className="ops-weather-icon" aria-hidden="true"><Icon /></span>
}

type DayForecast = Weather['forecast'][number]

function ParkWeather({ weather, today }: { weather: Weather; today: string }) {
  const [date, setDate] = useState(today)
  const forecasts: DayForecast[] = [
    { date: today, condition: weather.condition, high: weather.high, low: weather.low },
    ...weather.forecast.filter((forecast) => forecast.date !== today),
  ]
  const picked = forecasts.find((forecast) => forecast.date === date) ?? forecasts[0]
  const isToday = picked.date === today

  return (
    <>
      <div className="ops-weather-content">
        <div className="ops-weather-main">
          <WeatherIcon condition={picked.condition} />
          <div>
            <strong>{isToday ? weather.temperature : picked.high}<small>℃</small></strong>
            <span className="ops-weather-condition">{picked.condition}</span>
            <span>{isToday ? '当前温度' : '预报最高气温'}</span>
          </div>
        </div>
        <dl className="ops-weather-metrics">
          <div><dt>最高气温</dt><dd>{picked.high} ℃</dd></div>
          <div><dt>最低气温</dt><dd>{picked.low} ℃</dd></div>
          {isToday && <><div><dt>相对湿度</dt><dd>{weather.humidity}%</dd></div><div><dt>风况</dt><dd>{weather.wind}</dd></div></>}
        </dl>
      </div>
      <div className="ops-forecast" role="group" aria-label="切换预报日期">
        {forecasts.map((forecast) => (
          <button type="button" key={forecast.date} aria-pressed={forecast.date === picked.date} onClick={() => setDate(forecast.date)}>
            <strong>{forecast.date === today ? '今天' : forecastDay.format(new Date(`${forecast.date}T12:00:00+08:00`))}</strong>
            <span>{forecast.condition}</span>
            <small>{forecast.low}–{forecast.high} ℃</small>
          </button>
        ))}
      </div>
      <p className="ops-weather-updated">数据更新于 <time dateTime={weather.updated_at}>{formatTime(weather.updated_at)}</time></p>
    </>
  )
}

export function EnvironmentPage({ data }: OperationsProps) {
  const { weather, enclosures } = data
  const { sourceUrl, remaining } = splitWeatherAttributions(weather)

  return (
    <div className="ops-page">
      <PageHeading title="气象环境" detail="查看园区室外天气，以及馆舍最近一次温湿度记录。" />
      <section className="ops-panel ops-weather" aria-label="园区天气">
        <div className="ops-panel-heading">
          <div><h2>园区室外天气</h2>{weather && <p>{weather.location}</p>}</div>
          {weather?.source && <span className="ops-source"><WeatherSource name={weather.source} href={sourceUrl} /></span>}
        </div>
        {weather ? <>
          <ParkWeather weather={weather} today={data.date} />
          <WeatherAttributions values={remaining} />
        </> : <p className="ops-weather-empty">{data.weather_configured ? '天气数据暂时获取失败' : '天气服务未接入'}</p>}
      </section>
      <section className="ops-panel" aria-label="馆舍测量记录">
        <div className="ops-panel-heading"><h2>馆舍环境</h2></div>
        <Table<Enclosure> rowKey="id" aria-label="馆舍环境测量列表" columns={enclosureColumns} dataSource={enclosures} scroll={{ x: 750 }}
          pagination={false} locale={{ emptyText: '暂无馆舍记录' }} />
      </section>
    </div>
  )
}

type TaskFields = {
  title: string
  kind: Task['kind']
  enclosure_id: Enclosure['id']
  animal_id?: Animal['id']
  due_at: string
  assignee: string
  note?: string
}

export function TasksPage({ data, onRefresh }: OperationsProps) {
  const { message } = App.useApp()
  const [params, setParams] = useSearchParams()
  const [kind, setKind] = useState<Task['kind']>()
  const [formOpen, setFormOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [completing, setCompleting] = useState<Task['id']>()
  const [reportTask, setReportTask] = useState<Task | null>(null)
  const [completionNote, setCompletionNote] = useState('')
  const [error, setError] = useState('')
  const [formError, setFormError] = useState('')
  const [form] = Form.useForm<TaskFields>()
  const statusParam = params.get('status')
  const status = statusParam === 'pending' || statusParam === 'completed' ? statusParam : undefined
  const taskId = params.get('task')
  const currentEnclosure = Form.useWatch('enclosure_id', form)
  const filtered = data.tasks.filter((task) => (!taskId || task.id === taskId) && (!kind || task.kind === kind) && (!status || task.status === status))

  async function completeTask(task: Task, note?: string) {
    setCompleting(task.id)
    setError('')
    try {
      await api(`/api/tasks/${encodeURIComponent(task.id)}`, {
        method: 'PATCH', body: JSON.stringify({ status: 'completed', completion_note: note }),
      })
      setReportTask(null)
      message.success('任务已完成')
      try {
        await onRefresh()
      } catch {
        message.warning('完成状态已保存，刷新页面后可查看。')
      }
    } catch (requestError) {
      setError(errorText(requestError))
    } finally {
      setCompleting(undefined)
    }
  }

  function requestCompletion(task: Task) {
    if (!task.source_alert_id && !task.video_evidence) {
      void completeTask(task)
      return
    }
    setError('')
    setCompletionNote('')
    setReportTask(task)
  }

  const columns: TableColumnsType<Task> = [
    {
      title: '任务名称',
      key: 'title',
      render: (_, task) => <div className="ops-record-name">
        <strong>{task.title}</strong>
        {task.note && <span title={task.note}>{task.note}</span>}
        {task.source_alert_id && <Link to={`/alerts?alert=${encodeURIComponent(task.source_alert_id)}`}>来源告警</Link>}
        {task.video_evidence && <VideoEvidenceLink evidence={task.video_evidence} className="ops-video-evidence" />}
        {task.video_evidence && task.completion_note && <span className="ops-completion-note">完成记录 · {task.completion_note}</span>}
      </div>,
    },
    { title: '类型', dataIndex: 'kind', render: (value: Task['kind']) => taskKinds[value] },
    { title: '馆舍', dataIndex: 'enclosure_name' },
    { title: '负责人', dataIndex: 'assignee' },
    { title: '截止时间', dataIndex: 'due_at', render: formatTime },
    { title: '状态', dataIndex: 'status', render: (value: Task['status']) => <StatusTag value={value} label={taskStatus[value]} /> },
    {
      title: '操作',
      key: 'actions',
      align: 'right',
      render: (_, task) => task.status === 'pending' ? <Button aria-label={`完成任务 ${task.title}`} type="link" loading={completing === task.id}
        disabled={Boolean(completing && completing !== task.id)} onClick={() => requestCompletion(task)}>标记完成</Button> : <span className="ops-empty-text">—</span>,
    },
  ]

  function openTask() {
    setFormError('')
    form.resetFields()
    form.setFieldsValue({ kind: 'feeding' })
    setFormOpen(true)
  }

  async function saveTask(fields: TaskFields) {
    const deadline = new Date(`${fields.due_at}+08:00`)
    if (Number.isNaN(deadline.getTime())) {
      setFormError('请输入有效的截止日期和时间。')
      return
    }

    setSaving(true)
    setFormError('')
    try {
      await api('/api/tasks', {
        method: 'POST',
        body: JSON.stringify({
          ...fields,
          due_at: deadline.toISOString(),
          title: fields.title.trim(),
          assignee: fields.assignee.trim(),
          note: fields.note?.trim(),
        }),
      })
      setFormOpen(false)
      setKind(undefined)
      setParams((current) => {
        const next = new URLSearchParams(current)
        next.delete('status')
        next.delete('task')
        return next
      }, { replace: true })
      message.success('任务已创建')
      try {
        await onRefresh()
      } catch {
        message.warning('任务已创建，刷新页面后可查看。')
      }
    } catch (requestError) {
      setFormError(errorText(requestError))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="ops-page">
      <PageHeading title="饲养巡检" detail="安排饲养和巡检任务，查看负责人、截止时间和完成情况。" action={<Button type="primary" onClick={openTask}>新建任务</Button>} />
      <section className="ops-panel" aria-label="饲养和巡检任务">
        <div className="ops-toolbar">
          <div className="ops-filters">
            <Select aria-label="按任务类型筛选" value={kind} allowClear placeholder="全部类型" onChange={setKind}
              options={[{ value: 'feeding', label: taskKinds.feeding }, { value: 'inspection', label: taskKinds.inspection }]} />
            <Select aria-label="按任务状态筛选" value={status} allowClear placeholder="全部状态" onChange={(value) => setQueryValue(setParams, 'status', value)}
              options={[{ value: 'pending', label: taskStatus.pending }, { value: 'completed', label: taskStatus.completed }]} />
            {taskId && <Button onClick={() => setQueryValue(setParams, 'task')}>查看全部任务</Button>}
          </div>
          <p className="ops-count" aria-live="polite">共 {filtered.length} 项任务</p>
        </div>
        {error && !reportTask && <Alert className="ops-panel-alert" type="error" showIcon title={error} />}
        <Table<Task> aria-label="饲养巡检任务列表" rowKey="id" columns={columns} dataSource={filtered} scroll={{ x: 810 }}
          pagination={filtered.length > 8 ? { pageSize: 8, showSizeChanger: false } : false}
          locale={{ emptyText: data.tasks.length ? '没有符合条件的任务' : '暂无饲养巡检任务' }} />
      </section>

      <Modal title="记录巡检结果" open={reportTask !== null} onCancel={() => { if (!completing) setReportTask(null) }}
        onOk={() => { if (reportTask) void completeTask(reportTask, completionNote.trim() || undefined) }}
        okText="完成任务" cancelText="取消" confirmLoading={Boolean(completing)}>
        <div className="ops-form">
          {error && reportTask && <Alert type="error" showIcon title={error} />}
          {reportTask?.video_evidence && <VideoEvidenceLink evidence={reportTask.video_evidence} className="ops-video-evidence" />}
          <Form.Item label="巡检结果" htmlFor="inspection-completion-note" extra={reportTask?.source_alert_id ? '提交后将同步到来源告警。' : undefined}>
            <Input.TextArea id="inspection-completion-note" value={completionNote} onChange={(event) => setCompletionNote(event.target.value)}
              rows={4} maxLength={2000} placeholder="填写现场情况和已采取的措施（可选）" disabled={Boolean(completing)} />
          </Form.Item>
        </div>
      </Modal>

      <Modal title="新建任务" open={formOpen} onCancel={() => setFormOpen(false)} onOk={() => form.submit()} okText="创建任务" cancelText="取消" confirmLoading={saving} forceRender>
        <Form form={form} layout="vertical" onFinish={saveTask} className="ops-form">
          {formError && <Alert type="error" showIcon title={formError} />}
          <Form.Item name="title" label="任务名称" rules={[{ required: true, whitespace: true, message: '请输入任务名称' }]}>
            <Input maxLength={100} placeholder="填写饲养或巡检任务名称" />
          </Form.Item>
          <div className="ops-form-grid">
            <Form.Item name="kind" label="任务类型" rules={[{ required: true, message: '请选择任务类型' }]}>
              <Select options={[{ value: 'feeding', label: taskKinds.feeding }, { value: 'inspection', label: taskKinds.inspection }]} />
            </Form.Item>
            <Form.Item name="enclosure_id" label="馆舍" rules={[{ required: true, message: '请选择馆舍' }]}>
              <Select placeholder="选择馆舍" options={enclosureOptions(data.enclosures)} onChange={() => form.setFieldValue('animal_id', undefined)} />
            </Form.Item>
            <Form.Item name="animal_id" label="关联动物">
              <Select allowClear disabled={!currentEnclosure} placeholder="可选" options={data.animals.filter((animal) => animal.enclosure_id === currentEnclosure)
                .map((animal) => ({ value: animal.id, label: animal.name }))} />
            </Form.Item>
            <Form.Item name="assignee" label="负责人" rules={[{ required: true, whitespace: true, message: '请输入负责人' }]}>
              <Input maxLength={40} placeholder="填写负责人姓名" />
            </Form.Item>
          </div>
          <Form.Item name="due_at" label="截止时间（北京时间）" rules={[{ required: true, message: '请选择截止时间' }]}>
            <Input type="datetime-local" />
          </Form.Item>
          <Form.Item name="note" label="任务说明">
            <Input.TextArea rows={3} maxLength={1000} placeholder="可选" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}
