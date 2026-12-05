import { useId } from 'react'
import { formatLines } from '../labels'
import './SourcePanel.css'

interface Props {
  filename: string
  text: string
  /** Lines to highlight, 1-based and inclusive. */
  highlight?: { start: number; end: number }
  /** Lets a link elsewhere on the page point at the panel. */
  id?: string
}

/** Numbered source lines; long lines scroll inside the panel. */
export function SourcePanel({ filename, text, highlight, id }: Props) {
  const headingId = useId()
  const isReferenced = (line: number) =>
    highlight !== undefined && line >= highlight.start && line <= highlight.end

  return (
    <div id={id} className="source-panel">
      <h2 id={headingId} className="source-panel__filename">
        {filename}
      </h2>
      <div
        className="source-panel__scroll"
        role="region"
        aria-labelledby={headingId}
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- lets keyboard users scroll long lines
        tabIndex={0}
      >
        <ol className="source-panel__lines">
          {sourceLines(text).map((line, index) => (
            <li
              key={index}
              className={isReferenced(index + 1) ? 'is-referenced' : undefined}
            >
              <span className="source-panel__number" aria-hidden="true">
                {index + 1}
              </span>
              <code>{line}</code>
            </li>
          ))}
        </ol>
      </div>
      {highlight && (
        <p className="source-panel__caption">
          Referenced {formatLines(highlight.start, highlight.end)}
        </p>
      )}
    </div>
  )
}

/** The number of lines the panel shows for `text`. */
export function lineCount(text: string): number {
  return sourceLines(text).length
}

/** Split like an editor: any line ending, and a final newline adds no line. */
function sourceLines(text: string): string[] {
  const normalized = text.replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  return normalized.endsWith('\n') ? lines.slice(0, -1) : lines
}
