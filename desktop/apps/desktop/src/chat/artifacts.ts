import type {Scope, Version} from './kinds'
import type {Frame} from './tools'

// A model can double escape line breaks in a JSON CSS string. Only unescape
// at declaration boundaries. Preserve escapes in comments, URLs and strings.
export function cssText(css:string) {
  return css.replace(/\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|url\((?:\\[\s\S]|[^)\\])*\)|([;{])(?:\\r)?\\n(?=\s*(?:[a-z-][\w-]*\s*:|}))/gi,
    (original,boundary)=>boundary?boundary+'\n':original)
}

// Only fresh model output is checked here. Native dialogs are blocked in
// the preview, so a button wired to one can silently do nothing.
export function scriptText(source:string){
  // A JSON-escaped form feed can swallow the f in a function declaration
  // after a line comment. Only recover this exact shape in generated files.
  if(!source.includes('\f')||source.includes('\x60')||source.includes('/*'))return source
  return source.replace(/^([ \t]*\/\/[^\n\r\f]*)\f(?=unction\s+[$\w]+\s*\([^()\n]*\)\s*\{)/gm,'$1\nf')
}

export function scriptProblems(source:string){
  const issues:string[]=[]
  if(/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(source))
    issues.push('The script contains a control character. Check newlines and complete function declarations.')
  if(/(?:^|[\n;={]|\bif\s*\(|=>)\s*(?:window\.)?(?:confirm|alert|prompt)\s*\(/.test(source))
    issues.push('Native dialogs are blocked. Replace confirm, alert or prompt with inline interaction. Make every button work.')
  return issues
}

export type FormReceipt={field:string,displayed:boolean,removed?:boolean,persisted?:boolean}
export type BrowserReceipt={button:string,changed:boolean,controls:string[],body:string,form?:FormReceipt}
export function receiptFor(screen:Frame,probe:Frame): BrowserReceipt {
  const form=probe.inspection?.form
  return {button:probe.inspection?.clicked??'',changed:!!probe.inspection?.changed,
    ...(form?{form:{field:form.field,displayed:form.displayed,
      ...(form.persisted!==undefined?{persisted:form.persisted}:{}),
      ...(form.removed!==undefined?{removed:form.removed}:{})}}:{}),
    controls:screen.controls.slice(0,32),body:screen.text.slice(0,1800)}
}

export function checkRevision(scope:Scope,previous:Version|undefined,now:BrowserReceipt){
  const before=previous?.browser
  if(!before||scope!=='style'||!before.changed||!before.button)return []
  if(before.form||now.form){
    if(!before.form||!now.form||before.button!==now.button||before.form.field!==now.form.field)return []
    if(before.form.displayed&&!now.form.displayed)
      return ['The submitted value no longer appears outside the input after clicking '+before.button]
    if(before.form.persisted&&now.form.persisted===false)
      return ['A submitted value previously visible after reload no longer appeared. Check local storage restoration.']
    if(before.form.removed&&now.form.removed===false)
      return ['Removal of a submitted entry could no longer be verified. Check the row action.']
    return []
  }
  // A style-only edit may legitimately move a control outside the viewport.
  // Only treat the exact same visible action losing its effect as a regression.
  if(now.button===before.button && !now.changed)
    return ['A previously responsive control stopped changing the page: '+before.button]
  return []
}
