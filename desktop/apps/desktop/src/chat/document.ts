import {parse, serialize, defaultTreeAdapter as tree, html, type DefaultTreeAdapterTypes as Nodes} from 'parse5'

type Element=Nodes.Element
function element(name:string,attrs:Record<string,string>) {
  return tree.createElement(name,html.NS.HTML,Object.entries(attrs).map(([name,value])=>({name,value})))
}

// Parse without a browsing context. Generated markup must never execute or
// fetch resources in the privileged desktop webview. The Harness owns both
// local entry points, including when the model returns just a body fragment.
export function projectDocument(source:string) {
  const clean=source.replace(/(=\s*)\\"([^<>"]*?)\\"/g,'$1"$2"')
    .replace(/>(?:\\[rn]\s*)+(?=<)/g,'>\n')
  const doc=parse(clean)
  const root=doc.childNodes.find((n):n is Element=>'tagName' in n && n.tagName==='html')!
  const head=root.childNodes.find((n):n is Element=>'tagName' in n && n.tagName==='head')
  const body=root.childNodes.find((n):n is Element=>'tagName' in n && n.tagName==='body')
  if(!head||!body)throw Error('Expected a complete HTML body')
  let module=false,viewport=false
  const pending=[root]
  while(pending.length){
    const node=pending.pop()!
    for(const child of [...node.childNodes]){
      if(!tree.isElementNode(child))continue
      const attr=(name:string)=>child.attrs.find(a=>a.name===name)?.value.trim()
      const tag=child.tagName
      if(tag==='meta'&&attr('name')?.toLowerCase()==='viewport')viewport=true
      if(tag==='base'||(tag==='link'&&attr('rel')?.toLowerCase().split(/\s+/).includes('stylesheet'))){
        tree.detachNode(child)
        continue
      }
      if(tag==='script'&&!['application/json','application/ld+json'].includes(attr('type')??'')){
        const content=child.childNodes.some(n=>tree.isTextNode(n)&&n.value.trim())
        if(!attr('src')&&content)throw Error('Move all inline JavaScript to app.js')
        if(attr('type')==='module')module=true
        tree.detachNode(child)
        continue
      }
      if(child.attrs.some(a=>/^on[a-z]+$/i.test(a.name)))throw Error('Move inline handlers to app.js with addEventListener')
      pending.push(child)
    }
  }
  if(!viewport)tree.appendChild(head,element('meta',{name:'viewport',content:'width=device-width, initial-scale=1'}))
  tree.appendChild(head,element('link',{rel:'stylesheet',href:'style.css'}))
  tree.appendChild(head,element('script',module?{src:'app.js',type:'module'}:{src:'app.js',defer:''}))
  const result=serialize(doc)
  return doc.childNodes.some(n=>tree.isDocumentTypeNode(n))?result:'<!DOCTYPE html>'+result
}
