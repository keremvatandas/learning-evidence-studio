import { removeDatabase } from './database.ts'

export default function teardown() {
  removeDatabase()
}
