/** The words the UI uses for domain values, in one place. */
import type { Factor } from './api'

export const FACTOR_LABELS: Record<Factor, string> = {
  knowledge: 'Knowledge',
  application: 'Application',
  self_evaluation: 'Self-evaluation',
}

export function goalLabel(position: number): string {
  return `G${position}`
}

export function questionLabel(position: number): string {
  return `Q${position}`
}

/** "line 2" or "lines 3–4". */
export function formatLines(start: number, end: number): string {
  return start === end ? `line ${start}` : `lines ${start}–${end}`
}

export function pluralize(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}
