/** The single gateway to the backend API. Types mirror the backend schemas. */

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly field?: string

  constructor(status: number, code: string, message: string, field?: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.field = field
  }
}

export type AssessmentState = 'setup' | 'interview' | 'review'
export type Factor = 'knowledge' | 'application' | 'self_evaluation'
export type AnswerStatus = 'answered' | 'skipped'
export type Decision = 'sufficient' | 'follow_up' | 'pending'

export interface Health {
  status: string
}

export interface AssessmentRef {
  id: string
  state: AssessmentState
  revision: number
}

export interface Session {
  csrfToken: string
  assessment: AssessmentRef | null
}

export interface GoalText {
  text: string
}

/** What a teacher sets up; the example package has the same shape. */
export interface AssessmentInput {
  title: string
  sourceFilename: string
  sourceText: string
  goals: GoalText[]
}

export type Example = AssessmentInput

export interface Goal {
  id: string
  position: number
  text: string
}

export interface DraftQuestion {
  goalId: string
  factor: Factor
  prompt: string
  lineStart: number
  lineEnd: number
}

export interface Question extends DraftQuestion {
  id: string
  position: number
}

export interface AnswerInput {
  status: AnswerStatus
  text: string
}

export interface Answer extends AnswerInput {
  questionId: string
  answeredAt: string
}

export interface Assessment {
  id: string
  title: string
  sourceFilename: string
  sourceText: string
  state: AssessmentState
  revision: number
  createdAt: string
  goals: Goal[]
  questions: Question[]
  answers: Answer[]
}

export interface Drafts {
  mode: 'offline' | 'manual'
  questions: DraftQuestion[]
}

export interface InterviewStarted {
  state: AssessmentState
  revision: number
  questions: Question[]
}

export interface Completion {
  state: AssessmentState
  revision: number
}

export interface ReviewInput {
  decision: Exclude<Decision, 'pending'>
  note: string
  citedQuestionIds: string[]
}

export interface Review {
  decision: Decision
  note: string
  citedQuestionIds: string[]
  decidedAt: string | null
}

export interface SavedReview extends Review {
  goalId: string
}

export interface Coverage {
  questionId: string
  factor: Factor
  status: AnswerStatus
}

export interface ReportAnswer {
  status: AnswerStatus
  text: string
  answeredAt: string
}

export interface ReportQuestion {
  id: string
  position: number
  factor: Factor
  prompt: string
  lineStart: number
  lineEnd: number
  answer: ReportAnswer
}

export interface ReportGoal {
  id: string
  position: number
  text: string
  coverage: Coverage[]
  questions: ReportQuestion[]
  review: Review
}

export interface Report {
  assessment: Omit<Assessment, 'createdAt' | 'goals' | 'questions' | 'answers'>
  goals: ReportGoal[]
}

/** Sent as `X-CSRF-Token` on every write; set by `getSession`. */
let csrfToken: string | null = null

export function getHealth(): Promise<Health> {
  return request<Health>('/health')
}

/**
 * Concurrent callers share one request: two first-visit requests would create
 * two sessions, and the cookie could end up not matching the token kept here.
 */
let pendingSession: Promise<Session> | null = null

/**
 * Browsers offer Web Locks only to a secure context. Plain HTTP qualifies
 * only on localhost and 127.0.0.1, not on 0.0.0.0 (the address a server log
 * prints) or a LAN address, so name the local address of the same port.
 */
function lockUnavailableMessage(): string {
  if (globalThis.isSecureContext !== false) {
    return 'This browser has no Web Locks; open the app in a current browser.'
  }
  const local = new URL(location.href)
  local.hostname = 'localhost'
  return `This address is not a secure context, so the browser offers no Web Locks: open ${local.origin} on this computer, or serve the app over HTTPS.`
}

async function loadSession(): Promise<Session> {
  if (!navigator.locks) {
    throw new ApiError(0, 'session_lock_unavailable', lockUnavailableMessage())
  }
  // Tabs share cookies. Wait for the previous GET to apply Set-Cookie before
  // dispatching another one, including on the first visit and after a reset.
  // Every tab waits on this lock; REQUEST_TIMEOUT_MS keeps it from being held
  // forever.
  return navigator.locks.request('learning-evidence-studio:session', () =>
    request<Session>('/session', { cache: 'no-store' }),
  )
}

export function getSession(): Promise<Session> {
  pendingSession ??= loadSession()
    .then((session) => {
      csrfToken = session.csrfToken
      return session
    })
    .finally(() => {
      pendingSession = null
    })
  return pendingSession
}

export async function endSession(): Promise<void> {
  await request<void>('/session', { method: 'DELETE' })
  csrfToken = null
}

export function getExample(): Promise<Example> {
  return request<Example>('/example')
}

export function createAssessment(
  id: string,
  input: AssessmentInput,
): Promise<Assessment> {
  return write<Assessment>(`/assessments/${id}`, 'PUT', input)
}

/** Replaces the whole setup; allowed until the questions are approved. */
export function saveSetup(
  id: string,
  revision: number,
  input: AssessmentInput,
): Promise<Assessment> {
  return write<Assessment>(`/assessments/${id}/setup`, 'PUT', {
    revision,
    ...input,
  })
}

export function getAssessment(id: string): Promise<Assessment> {
  return request<Assessment>(`/assessments/${id}`)
}

export function draftQuestions(id: string, revision: number): Promise<Drafts> {
  return write<Drafts>(`/assessments/${id}/drafts`, 'POST', {
    revision,
    mode: 'offline',
  })
}

export function approveQuestions(
  id: string,
  revision: number,
  questions: DraftQuestion[],
): Promise<InterviewStarted> {
  return write<InterviewStarted>(`/assessments/${id}/interview`, 'PUT', {
    revision,
    questions,
  })
}

export function saveAnswer(
  id: string,
  questionId: string,
  input: AnswerInput,
): Promise<Answer> {
  return write<Answer>(`/assessments/${id}/answers/${questionId}`, 'PUT', input)
}

/** Ends the interview; questions without an answer are recorded as skipped. */
export function completeInterview(
  id: string,
  revision: number,
): Promise<Completion> {
  return write<Completion>(`/assessments/${id}/completion`, 'PUT', {
    revision,
    confirmSkipped: true,
  })
}

export function getReport(id: string): Promise<Report> {
  return request<Report>(`/assessments/${id}/report`)
}

export function saveReview(
  id: string,
  goalId: string,
  input: ReviewInput,
): Promise<SavedReview> {
  return write<SavedReview>(
    `/assessments/${id}/reviews/${goalId}`,
    'PUT',
    input,
  )
}

/**
 * No request may hang: a pending load keeps Start over disabled, a pending
 * write keeps its form locked, and the session load holds a lock every tab
 * waits on. Every write is safe to retry after a lost response.
 */
const REQUEST_TIMEOUT_MS = 15_000

function write<T>(path: string, method: string, body: unknown): Promise<T> {
  return request<T>(path, { method, body: JSON.stringify(body) })
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set('Accept', 'application/json')
  if (init.body !== undefined) {
    headers.set('Content-Type', 'application/json')
  }
  if (init.method !== undefined && csrfToken !== null) {
    headers.set('X-CSRF-Token', csrfToken)
  }

  const signal = init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  const unreachable = () =>
    new ApiError(0, 'network_error', 'Cannot reach the server.')
  let response: Response
  try {
    response = await fetch(`/api${path}`, { ...init, headers, signal })
  } catch {
    throw unreachable()
  }

  try {
    if (!response.ok) {
      throw await toApiError(response)
    }
    if (response.status === 204) {
      return undefined as T
    }
    return (await response.json()) as T
  } catch (caught) {
    // Timed out while reading the body, of a success or of an error.
    if (signal.aborted) throw unreachable()
    throw caught
  }
}

interface ErrorBody {
  code: string
  message: string
  field?: string
}

async function toApiError(response: Response): Promise<ApiError> {
  const body: unknown = await response.json().catch(() => null)
  if (isErrorBody(body)) {
    return new ApiError(response.status, body.code, body.message, body.field)
  }
  return new ApiError(
    response.status,
    'unexpected_response',
    `Request failed with status ${response.status}.`,
  )
}

function isErrorBody(value: unknown): value is ErrorBody {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const { code, message, field } = value as Record<string, unknown>
  return (
    typeof code === 'string' &&
    typeof message === 'string' &&
    (field === undefined || typeof field === 'string')
  )
}
