import { describe, expect, it } from 'vitest'
import type { AssessmentInput } from '../../api'
import { example, makeAssessment } from '../../test/fixtures'
import { mergeSetup, unsettledFields } from './mergeSetup'

const base: AssessmentInput = example
const goals = (...texts: string[]) => texts.map((text) => ({ text }))

describe('mergeSetup', () => {
  it('keeps a field both sides changed the same way', () => {
    const mine = { ...base, title: 'Same' }

    expect(mergeSetup(base, mine, { ...base, title: 'Same' })).toEqual({
      merged: mine,
      conflicts: {},
    })
  })

  it('takes the stored value of a field the form left alone', () => {
    const theirs = { ...base, sourceText: 'print(1)\n' }

    expect(mergeSetup(base, base, theirs)).toEqual({
      merged: theirs,
      conflicts: {},
    })
  })

  it('keeps the form value of a field only the form changed', () => {
    const mine = { ...base, title: 'Mine' }

    expect(mergeSetup(base, mine, base)).toEqual({
      merged: mine,
      conflicts: {},
    })
  })

  it('keeps the form value and records the stored one on a conflict', () => {
    const mine = { ...base, title: 'Mine', sourceFilename: 'mine.py' }
    const theirs = { ...base, title: 'Theirs', sourceText: 'print(1)\n' }

    expect(mergeSetup(base, mine, theirs)).toEqual({
      merged: { ...mine, sourceText: 'print(1)\n' },
      conflicts: { title: 'Theirs' },
    })
  })

  it('treats the goals as one field', () => {
    const mine = { ...base, goals: goals('A', base.goals[1].text) }
    const theirs = { ...base, goals: goals(base.goals[0].text, 'B') }

    // Different goals changed on each side still conflict: no per-goal merge.
    expect(mergeSetup(base, mine, theirs)).toEqual({
      merged: mine,
      conflicts: { goals: theirs.goals },
    })
    expect(mergeSetup(base, base, { ...base, goals: goals('Only') })).toEqual({
      merged: { ...base, goals: goals('Only') },
      conflicts: {},
    })
  })

  describe('with a conflict still open', () => {
    // The last merge left title open: the form has "Mine", the store "Theirs".
    const seen = { ...base, title: 'Theirs' }
    const mine = { ...base, title: 'Mine' }

    it('keeps it while the store still differs, even if unchanged', () => {
      expect(mergeSetup(seen, mine, seen, ['title'])).toEqual({
        merged: mine,
        conflicts: { title: 'Theirs' },
      })
    })

    it('keeps it with the newly stored value', () => {
      const theirs = { ...base, title: 'Newer' }

      expect(mergeSetup(seen, mine, theirs, ['title'])).toEqual({
        merged: mine,
        conflicts: { title: 'Newer' },
      })
    })

    it('drops it once both sides hold the same value', () => {
      expect(mergeSetup(seen, mine, mine, ['title'])).toEqual({
        merged: mine,
        conflicts: {},
      })
    })
  })

  describe('unsettledFields', () => {
    it('finds none when the setups agree', () => {
      expect(unsettledFields([base, { ...base }])).toEqual([])
      expect(unsettledFields([base])).toEqual([])
    })

    it('names each field the setups disagree on', () => {
      const other = { ...base, title: 'Other', sourceFilename: 'other.py' }

      expect(unsettledFields([base, base, other])).toEqual([
        'title',
        'sourceFilename',
      ])
    })

    it('compares the goals as one field', () => {
      const other = { ...base, goals: goals(base.goals[0].text) }

      expect(unsettledFields([base, other])).toEqual(['goals'])
    })
  })

  it('returns plain setup values from a stored assessment', () => {
    const theirs = makeAssessment({ title: 'Stored', revision: 2 })

    const { merged } = mergeSetup(base, base, theirs)

    // Only what the setup request carries: no ids, positions or revision.
    expect(merged).toEqual({ ...base, title: 'Stored' })
    expect(merged.goals[0]).toEqual({ text: base.goals[0].text })
  })
})
