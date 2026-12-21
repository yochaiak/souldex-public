// The worklet publishes bounded mono blocks and never plays the microphone.
class MicrophoneCapture extends AudioWorkletProcessor {
  constructor(options) {
    super()
    this.remaining=options.processorOptions.frames
    this.buffer=new Float32Array(4096)
    this.used=0
    this.finished=false
    this.port.onmessage=event=>{if(event.data==='stop')this.finish()}
  }
  flush(){
    if(!this.used)return
    const block=this.buffer.slice(0,this.used)
    this.port.postMessage(block,[block.buffer])
    this.used=0
  }
  finish(){
    if(this.finished)return
    this.finished=true
    this.flush()
    this.port.postMessage('done')
  }
  process(inputs){
    if(this.finished)return false
    const input=inputs[0]?.[0]
    if(input){
      const count=Math.min(input.length,this.remaining)
      for(let i=0;i<count;i++){
        this.buffer[this.used++]=input[i]
        if(this.used===this.buffer.length)this.flush()
      }
      this.remaining-=count
      if(this.remaining===0)this.finish()
    }
    return !this.finished
  }
}
registerProcessor('souldex-microphone',MicrophoneCapture)
