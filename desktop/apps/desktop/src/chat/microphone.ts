import worklet from './microphoneWorklet.js?url&no-inline'

export const recordingLimit=60
const targetRate=16000

// Canonical signed little-endian PCM. For a higher device rate, integrate
// each output sample's source window before quantizing to reduce aliasing.
export function encodeRecording(blocks:Float32Array[],rate:number):string{
  const count=blocks.reduce((n,block)=>n+block.length,0)
  if(!Number.isInteger(rate)||rate<8000||rate>96000||!count||count>rate*recordingLimit)throw Error('audio')
  const source=new Float32Array(count)
  let offset=0
  for(const block of blocks){source.set(block,offset);offset+=block.length}
  const length=Math.floor(count*targetRate/rate)
  if(!length)throw Error('audio')
  const bytes=new Uint8Array(length*2),pcm=new DataView(bytes.buffer)
  const ratio=rate/targetRate
  for(let i=0;i<length;i++){
    const from=i*ratio,to=Math.min(count,(i+1)*ratio)
    let sample=0
    for(let j=Math.floor(from);j<to;j++){
      const weight=Math.min(to,j+1)-Math.max(from,j)
      sample+=(source[j]??0)*weight
    }
    sample/=to-from
    const value=Number.isFinite(sample)?Math.max(-1,Math.min(1,sample)):0
    pcm.setInt16(i*2,Math.round(value*(value<0?32768:32767)),true)
  }
  let binary=''
  for(let i=0;i<bytes.length;i+=16384)binary+=String.fromCharCode(...bytes.subarray(i,i+16384))
  return btoa(binary)
}

type Capture={result:Promise<string|undefined>,stop:()=>void}
export function captureMicrophone(signal:AbortSignal,onReady:()=>void,onProgress:(seconds:number)=>void):Capture{
  let context:AudioContext|undefined,stream:MediaStream|undefined,node:AudioWorkletNode|undefined
  let source:MediaStreamAudioSourceNode|undefined,closed=false,stopping=false
  let timer:ReturnType<typeof setTimeout>|undefined
  let samples=0,blocks:Float32Array[]=[]
  let complete:(value:string|undefined)=>void,fail:(error:unknown)=>void
  const result=new Promise<string|undefined>((resolve,reject)=>{complete=resolve;fail=reject})
  const stopTracks=()=>{for(const track of stream?.getTracks()??[])track.stop()}
  function cleanup(){
    if(closed)return
    closed=true;clearTimeout(timer);signal.removeEventListener('abort',cancel)
    stopTracks();source?.disconnect();node?.disconnect();node?.port.close()
    if(context)void context.close().catch(()=>{})
    blocks=[]
  }
  function cancel(){cleanup();complete(undefined)}
  function problem(error:unknown){if(!closed){cleanup();fail(error)}}
  function finish(){
    if(closed)return
    if(!samples){problem(Error('microphone_empty'));return}
    try{
      const data=encodeRecording(blocks,context!.sampleRate)
      cleanup();complete(data)
    }catch(error){problem(error)}
  }
  function stop(){
    if(closed||stopping||!node)return
    stopping=true;stopTracks();clearTimeout(timer)
    node.port.postMessage('stop')
    timer=setTimeout(()=>problem(Error('microphone_unavailable')),2000)
  }
  signal.addEventListener('abort',cancel,{once:true})
  if(signal.aborted){cancel();return {result,stop}}
  void (async()=>{
    try{
      if(!navigator.mediaDevices?.getUserMedia||!window.AudioContext)throw Error('microphone_unavailable')
      context=new AudioContext()
      if(context.sampleRate<8000||context.sampleRate>96000||!context.audioWorklet)throw Error('microphone_unavailable')
      // Both the permission request and AudioContext resume begin from the
      // user's Record button. A later permission reply is discarded after cancellation.
      const resume=context.resume()
      void resume.catch(error=>problem(error))
      stream=await navigator.mediaDevices.getUserMedia({audio:true,video:false})
      if(closed){stopTracks();return}
      await resume
      await context.audioWorklet.addModule(worklet)
      if(closed)return
      source=context.createMediaStreamSource(stream)
      node=new AudioWorkletNode(context,'souldex-microphone',{
        numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1],channelCount:1,
        channelCountMode:'explicit',channelInterpretation:'speakers',processorOptions:{frames:context.sampleRate*recordingLimit}
      })
      const rate=context.sampleRate
      node.port.onmessage=event=>{
        if(closed)return
        if(event.data==='done'){finish();return}
        const block=event.data
        if(!(block instanceof Float32Array)||block.length===0||samples+block.length>rate*recordingLimit){problem(Error('audio'));return}
        samples+=block.length;blocks.push(block);onProgress(Math.floor(samples/rate))
      }
      node.onprocessorerror=()=>problem(Error('audio'))
      for(const track of stream.getAudioTracks())track.addEventListener('ended',()=>{
        if(!closed&&!stopping)problem(Error('microphone_unavailable'))
      },{once:true})
      source.connect(node);node.connect(context.destination)
      timer=setTimeout(stop,recordingLimit*1000)
      onReady()
    }catch(error){
      if(closed)return
      problem(error instanceof DOMException&&error.name==='NotAllowedError'?Error('microphone_permission'):error)
    }
  })()
  return {result,stop}
}
