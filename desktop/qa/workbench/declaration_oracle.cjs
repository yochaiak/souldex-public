// Development comparison only. Parse fixed synthetic text without loading
// any project, resolving imports, emitting JavaScript or evaluating the text.
'use strict'
const { createHash } = require('node:crypto')
const ts = require('../../apps/desktop/node_modules/typescript/lib/typescript.js')

const forms = [
  'freight', 'catalog', 'duration', 'stamps',
  'visible', 'describe', 'discard', 'distinct',
]

function fixture(form, variant, place) {
  const id = String(form * 12 + variant * 4 + place).padStart(3, '0')
  const name = forms[form] + '_' + id
  const [x, y, tags] = [
    ['first', 'second', 'items'],
    ['net_cents', 'tax_cents', 'inputLabels'],
    ['left2', 'right2', 'entries_2'],
  ][variant]
  const tab = variant === 2 ? '\t' : '  '
  const semi = (form + place + variant) % 2 ? ';' : ''
  const fake = 'export function ' + name + '(x) { return x }'
  const label = [
    '"}} { ' + fake + '"',
    "'קפה { café } " + fake + "'",
    '"escaped \\" } ' + fake + ' { e\\u0301"',
  ][variant]
  const target = [
    'export function ' + name + '(' + x + ': number, ' + y + ': number): number {\n' +
      tab + 'return ' + x + ' - ' + y + semi + '\n}',
    'export function ' + name + '(' + tags + ': string[]): string[] {\n' +
      tab + 'return Array.from(new Set(' + tags + '))' + semi + '\n}',
    'export const ' + name + ' = (' + x + ': number): number => ' + x + ' * 60' + semi,
    'export const ' + name + ' = ' + tags + ' => [...new Set(' + tags + ')]' + semi,
    'export function ' + name + '(' + x + ': boolean): boolean { return !' + x + semi + ' }',
    'export function ' + name + '(' + x + ': string): string {\n' +
      tab + 'const caption = ' + label + semi + '\n' +
      tab + 'return caption + ' + x + semi + '\n}',
    'export function ' + name + '(): void {\n' +
      tab + '// } ' + fake + ' { \n' + tab + 'return' + semi + '\n}',
    'export const ' + name + ' = (' + tags + ': string[]): string[] => [...new Set(' + tags + ')]' + semi,
  ][form]
  const peers = [
    'const caption' + id + ' = ' + label + semi,
    'export default function choose' + id + '(v: string): string {\n' + tab + 'return v' + semi + '\n}',
    'export function neighbor' + id + '(n) {\n' + tab + 'return n + 3' + semi + '\n}',
    'function convert' + id + '(v: number): number { return v * 2' + semi + ' }',
    'export const enabled' + id + ' = true' + semi,
    'const local' + id + ' = (n: number) => n + 1' + semi,
  ]
  const shift = (form + place + variant) % peers.length
  const lines = variant || place ? [0, 1, 2].map(i => peers[(shift + i) % peers.length]) : []
  lines.splice(place, 0, target)
  const separator = [
    '\n',
    '\n\n// בדיקה · ' + fake + '\n',
    '\n/* inert } {\n   export const ' + name + ' = false\n*/\n\n',
  ][variant]
  const prefix = ['', '// Résumé · ״אב״\n', '\n/* ' + fake + ' */\n'][variant]
  const suffix = ['\n', '', '\n// End } ' + fake + '\n'][variant]
  return { source: prefix + lines.join(separator) + suffix, name }
}

function oracle({ source, name }) {
  const file = ts.createSourceFile('fixture.ts', source, ts.ScriptTarget.ESNext, false, ts.ScriptKind.TS)
  if (file.parseDiagnostics.length) throw new Error('Unexpected syntax error in ' + name)
  const matches = file.statements.filter(node => {
    const has = kind => node.modifiers?.some(m => m.kind === kind)
    if (!has(ts.SyntaxKind.ExportKeyword) || has(ts.SyntaxKind.DefaultKeyword)) return false
    if (ts.isFunctionDeclaration(node)) return node.name?.text === name
    if (!ts.isVariableStatement(node) || !(node.declarationList.flags & ts.NodeFlags.Const)) return false
    const decls = node.declarationList.declarations
    return decls.length === 1 && ts.isIdentifier(decls[0].name) && decls[0].name.text === name
  })
  if (matches.length !== 1) throw new Error('Expected one named declaration in ' + name)
  const [node] = matches
  const row = offset => file.getLineAndCharacterOfPosition(offset).line + 1
  return { source, name, start: row(node.getStart(file)), end: row(node.getEnd() - 1) }
}

const inputs = []
for (let form = 0; form < forms.length; ++form) {
  for (let variant = 0; variant < 3; ++variant) {
    for (let place = 0; place < 4; ++place) {
      const input = fixture(form, variant, place)
      inputs.push(input, { name: input.name, source: input.source.replaceAll('\n', '\r\n') })
    }
  }
}
if (new Set(inputs.map(x => x.source)).size !== inputs.length) throw new Error('Duplicate fixture')

const before = process.resourceUsage()
const cpuStart = process.cpuUsage()
const start = process.hrtime.bigint()
const rows = inputs.map(oracle)
const elapsed = process.hrtime.bigint() - start
const cpu = process.cpuUsage(cpuStart)
const after = process.resourceUsage()
const data = JSON.stringify(rows) + '\n'
process.stdout.write(data)
console.error(JSON.stringify({
  typescript: ts.version, fixtures: rows.length, sha256: createHash('sha256').update(data).digest('hex'),
  ast_wall_ns: Number(elapsed), ast_user_us: cpu.user, ast_system_us: cpu.system,
  process_peak_before_kib: before.maxRSS, process_peak_through_ast_kib: after.maxRSS,
}))
