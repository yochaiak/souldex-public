import assert from 'node:assert/strict'
import { documentName } from './filenames.ts'

assert.equal(documentName('Docs/Final_Budget-2025.PDF'), 'Final Budget-2025')
assert.equal(documentName('C:\\Notes\\Meeting_Log.TXT'), 'Meeting Log')
assert.equal(documentName('  Read_Me  '), 'Read Me')
assert.equal(documentName('/home/.env'), '.env')
assert.equal(documentName('Reports/Q1.summary.md'), 'Q1.summary')
assert.equal(documentName('ארכיון/דו״ח_שנתי.pdf'), 'דו״ח שנתי')
