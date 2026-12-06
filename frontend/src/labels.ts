/** The words the UI uses for domain values, in one place. */
import type { Decision, Difficulty, Factor } from './api'

export const FACTOR_LABELS: Record<Factor, string> = {
  knowledge: 'Knowledge',
  application: 'Application',
  process_continuity: 'Process continuity',
  self_evaluation: 'Self-evaluation',
  situated_understanding: 'Situated understanding',
}

export const DIFFICULTY_LABELS: Record<Difficulty, string> = {
  basic: 'Basic',
  intermediate: 'Intermediate',
  advanced: 'Advanced',
}

export const DECISION_LABELS: Record<Decision, string> = {
  pending: 'Pending review',
  sufficient: 'Sufficient evidence',
  follow_up: 'Follow-up needed',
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

const TIME_FORMAT = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
})

/** A server timestamp in the reader's time zone, e.g. "4 Dec 2026, 11:10". */
export function formatTime(iso: string): string {
  return TIME_FORMAT.format(new Date(iso))
}
