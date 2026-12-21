import { strictEqual as check } from 'node:assert'
import { initials as shorten } from './initials.ts'

check(shorten('תל אביב'), 'תא')
check(shorten('ים סוף'), 'יס')
check(shorten('ירושלים'), 'י')
check(shorten(''), '')
