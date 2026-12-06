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
export type Factor =
  | 'knowledge'
  | 'application'
  | 'process_continuity'
  | 'self_evaluation'
  | 'situated_understanding'
export type Difficulty = 'basic' | 'intermediate' | 'advanced'
export type AnswerStatus = 'answered' | 'skipped'
export type Decision = 'sufficient' | 'follow_up' | 'pending'

export interface Health {
  status: string
}

export interface Teacher {
  id: string
  email: string
}

export interface Session {
  csrfToken: string
  /** Null until a teacher signs in. */
  teacher: Teacher | null
  student?: { assessmentId: string } | null
  registrationOpen?: boolean
}

export type AIProvider = 'openai' | 'anthropic' | 'minimax'

export interface AISettings {
  provider: AIProvider
  model: string
  source: 'teacher' | 'server' | 'disabled'
}

export interface AISettingsInput {
  provider: AIProvider
  model: string | null
  apiKey?: string
}

/** One row of "Your assessments", with what deleting it removes. */
export interface AssessmentSummary {
  id: string
  title: string
  state: AssessmentState
  revision: number
  createdAt: string
  questionCount: number
  /** Answered questions; a skip carries no answer. */
  answerCount: number
  decisionCount: number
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
  difficulty?: Difficulty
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
  mode: 'offline' | 'manual' | 'ai'
  questions: DraftQuestion[]
  aiAvailable?: boolean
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
  difficulty?: Difficulty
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

const SESSION_LOCK = 'learning-evidence-studio:session'

/**
 * Run `task` while no other request that loads or replaces the session runs,
 * in any tab. Tabs share cookies: a GET /session sent with the old cookie
 * during a sign-in would create a session whose cookie replaces the new one.
 * Every waiter is bounded by REQUEST_TIMEOUT_MS.
 */
async function withSessionLock<T>(task: () => Promise<T>): Promise<T> {
  if (!navigator.locks) {
    throw new ApiError(0, 'session_lock_unavailable', lockUnavailableMessage())
  }
  return navigator.locks.request(SESSION_LOCK, task)
}

export function getSession(): Promise<Session> {
  pendingSession ??= withSessionLock(readSession).finally(() => {
    pendingSession = null
  })
  return pendingSession
}

async function readSession(): Promise<Session> {
  const session = await request<Session>('/session', { cache: 'no-store' })
  csrfToken = session.csrfToken
  return session
}

/** Sign in; the server replaces the session, so its new token is kept. */
export function login(email: string, password: string): Promise<Session> {
  return signIn('/auth/login', { email, password })
}

/** Create a teacher account and sign in to it. */
export function register(email: string, password: string): Promise<Session> {
  return signIn('/auth/register', { email, password })
}

export function loginStudent(code: string): Promise<Session> {
  return signIn('/auth/student', { code })
}

async function signIn(path: string, input: object): Promise<Session> {
  return withSessionLock(async () => {
    const session = await write<Session>(path, 'POST', input)
    csrfToken = session.csrfToken
    return session
  })
}

export function getAISettings(): Promise<AISettings> {
  return request('/teacher/settings/ai')
}

export function saveAISettings(input: AISettingsInput): Promise<AISettings> {
  return write('/teacher/settings/ai', 'PUT', input)
}

export function resetAISettings(): Promise<AISettings> {
  return request('/teacher/settings/ai', { method: 'DELETE' })
}

export function testAIConnection(): Promise<void> {
  return request('/teacher/settings/ai/test', {
    method: 'POST',
    signal: AbortSignal.timeout(AI_DRAFT_TIMEOUT_MS),
  })
}

export function copyAssessmentForStudent(
  id: string,
  copyId: string,
): Promise<Assessment> {
  return request(`/assessments/${id}/copies/${copyId}`, { method: 'PUT' })
}

export function startSupervisedInterview(id: string): Promise<Assessment> {
  return request(`/assessments/${id}/supervised-interview`, { method: 'POST' })
}

export function createStudentCode(
  id: string,
): Promise<{ code: string; expiresAt: string }> {
  return request(`/assessments/${id}/student-code`, { method: 'POST' })
}

export function getStudentAssessment(): Promise<Assessment> {
  return request('/student/assessment')
}

export function saveStudentAnswer(
  questionId: string,
  input: AnswerInput,
): Promise<Answer> {
  return write(`/student/answers/${questionId}`, 'PUT', input)
}

export function completeStudentInterview(
  revision: number,
): Promise<Completion> {
  return write('/student/completion', 'PUT', { revision, confirmSkipped: true })
}

/** Sign out; the next getSession() starts an anonymous session. */
export function logout(): Promise<void> {
  return withSessionLock(async () => {
    await request<void>('/auth/logout', { method: 'POST' })
    csrfToken = null
  })
}

export interface Dashboard {
  teacher: Teacher
  items: AssessmentSummary[]
}

/** Load the dashboard with a single browser session across both requests. */
export function getDashboard(): Promise<Dashboard | null> {
  return withSessionLock(async () => {
    const { teacher } = await readSession()
    if (!teacher) return null
    try {
      const { assessments } = await request<{
        assessments: AssessmentSummary[]
      }>('/assessments')
      return { teacher, items: assessments }
    } catch (caught) {
      // The server can invalidate the session independently of the browser.
      if (caught instanceof ApiError && caught.code === 'not_signed_in')
        return null
      throw caught
    }
  })
}

/** Deletes the assessment and everything in it; a second delete answers 404. */
export function deleteAssessment(id: string): Promise<void> {
  return request<void>(`/assessments/${id}`, { method: 'DELETE' })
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

export function draftQuestions(
  id: string,
  revision: number,
  mode: 'offline' | 'ai' = 'offline',
): Promise<Drafts> {
  return write<Drafts>(
    `/assessments/${id}/drafts`,
    'POST',
    { revision, mode },
    mode === 'ai' ? AbortSignal.timeout(AI_DRAFT_TIMEOUT_MS) : undefined,
  )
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
 * No request may hang: a pending load keeps the page busy, a pending
 * write keeps its form locked, and the session load holds a lock every tab
 * waits on.
 */
const REQUEST_TIMEOUT_MS = 15_000
const AI_DRAFT_TIMEOUT_MS = 30_000

function write<T>(
  path: string,
  method: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<T> {
  return request<T>(path, { method, body: JSON.stringify(body), signal })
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
