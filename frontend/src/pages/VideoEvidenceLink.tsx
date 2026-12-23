import { VideoCameraOutlined } from '@ant-design/icons'
import { Link } from 'react-router-dom'
import type { VideoEvidence } from '../api'

const seconds = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3, useGrouping: false })

export function VideoEvidenceLink({ evidence, className }: { evidence: VideoEvidence; className: string }) {
  const params = new URLSearchParams({
    job: evidence.job_id,
    frame: String(evidence.start_frame),
    end: String(evidence.end_frame),
  })
  const frames = evidence.start_frame === evidence.end_frame
    ? `第 ${evidence.start_frame} 帧`
    : `第 ${evidence.start_frame} 至 ${evidence.end_frame} 帧`
  const start = seconds.format(evidence.start_ms / 1000)
  const end = seconds.format(evidence.end_ms / 1000)
  const offset = start === end ? `${start} 秒` : `${start} 至 ${end} 秒`

  return <Link className={className} to={`/tracking?${params}`}>
    <VideoCameraOutlined />
    {evidence.is_demo ? '演示视频' : '视频证据'} · {evidence.sequence_name}
    <small>{frames}（{offset}）</small>
  </Link>
}
