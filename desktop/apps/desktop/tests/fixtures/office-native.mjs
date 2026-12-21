import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {build} from 'vite'

export const hash=bytes=>createHash('sha256').update(bytes).digest('hex')

export async function launchNativeChatRenderer(desktop){
  const bundle=await build({root:desktop,configFile:false,logLevel:'error',build:{write:false,minify:false}})
  const assets=new Map(bundle.output.map(a=>['/'+a.fileName,a.code??a.source]))
  const browser=await chromium.launch({headless:true,chromiumSandbox:true,
    ...(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome'})})
  return {browser,async open({locale,owner,title,invoke,pageErrors}){
    const page=await browser.newPage({offline:true,serviceWorkers:'block',viewport:{width:1360,height:900},
      locale:locale==='he'?'he-IL':'en-US'})
    page.setDefaultTimeout(12000)
    page.on('pageerror',error=>pageErrors.push(error.message))
    await page.route('**/*',route=>{
      const url=new URL(route.request().url()),path=url.pathname==='/'?'/index.html':url.pathname
      if(url.origin!=='http://localhost'||!assets.has(path)){pageErrors.push('Unexpected request '+path);return route.abort()}
      return route.fulfill({body:Buffer.from(assets.get(path)),contentType:path.endsWith('.html')?'text/html':
        path.endsWith('.js')?'application/javascript':path.endsWith('.css')?'text/css':'application/octet-stream'})
    })
    await page.exposeFunction('nativeChatBridge',invoke)
    await page.addInitScript(({owner,locale})=>{
      localStorage.setItem('ui_language',locale);localStorage.setItem('conversation',owner)
      window.isTauri=true
      window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:(command,args)=>window.nativeChatBridge(command,
        {message:args?.message,observation:args?.observation})}
    },{owner,locale})
    await page.goto('http://localhost/')
    await page.locator('.sdComposer textarea').waitFor()
    await page.locator('.sdTitle').filter({hasText:title}).waitFor()
    return page
  }}
}

export async function ask(page,question,locale){
  await page.locator('.sdComposer textarea').fill(question)
  const send=page.getByRole('button',{name:locale==='he'?'שליחת הודעה':'Send message',exact:true})
  assert.ok(await send.isEnabled())
  await send.click()
}
