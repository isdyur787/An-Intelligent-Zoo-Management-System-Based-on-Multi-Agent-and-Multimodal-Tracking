import type { AnimalStatus } from './api'

export const animalLabels: Record<AnimalStatus, string> = {
  normal: '正常', attention: '重点关注', observation: '观察中',
}

const timeZone = 'Asia/Shanghai'

export function formatDate(value: string | null | undefined, weekday = false) {
  if (!value) return '暂无记录'
  const date = new Date(value.length === 10 ? `${value}T00:00:00+08:00` : value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: 'long', day: 'numeric', weekday: weekday ? 'short' : undefined, timeZone,
  }).format(date)
}

export function formatTime(value: string | null | undefined, withDate = false) {
  if (!value) return '暂无记录'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat('zh-CN', {
    month: withDate ? '2-digit' : undefined, day: withDate ? '2-digit' : undefined,
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone,
  }).format(date)
}

export function shanghaiDate(value: string) {
  return new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone }).format(new Date(value))
}

export function observationLabel(kind: string) {
  const labels: Record<string, string> = { health: '健康观察', behavior: '行为观察', feeding: '采食观察', inspection: '巡检观察' }
  return labels[kind] ?? kind
}
