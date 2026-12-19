const{SerialPort}=require('serialport');
const{ReadlineParser}=require('@serialport/parser-readline');

// The second 16-button half is mounted mirrored. Keep the UI/game positions
// logical and reverse only the physical LED positions on their way to the board.
function reversedPosition(value){
  const position=Number(value);
  return Number.isInteger(position)&&position>=1&&position<=16?17-position:value;
}
function reversedMask(value){
  const mask=parseInt(value,16);
  if(!Number.isFinite(mask))return value;
  let out=0;
  for(let bit=0;bit<16;bit++)if(mask&(1<<bit))out|=1<<(15-bit);
  return out.toString(16).toUpperCase().padStart(4,'0');
}
function reversedDigits(value){
  return /^[0-9A-Fa-f]{16}$/.test(value)?[...value].reverse().join(''):value;
}
function mirrorCommand(command){
  const value=String(command).trim(),part=value.split(/\s+/);
  if(part[0]==='CAL'&&part.length===2&&/^\d+$/.test(part[1])){
    const channel=Number(part[1]);
    return `CAL ${channel>=17&&channel<=32?49-channel:channel}`;
  }
  if(part[0]==='LEDS'&&part.length===6)return `LEDS ${part[1]} ${reversedMask(part[2])} ${part[3]} ${part[4]} ${reversedPosition(part[5])}`;
  if(part[0]==='COLORS'&&part[1]==='O'&&part.length===3)return `COLORS O ${reversedDigits(part[2])}`;
  if(part[0]==='COLORS2'&&part.length===3)return `COLORS2 ${part[1]} ${reversedDigits(part[2])}`;
  if(part[0]==='DOTS2'&&part.length===5)return `DOTS2 ${part[1]} ${part[2]} ${reversedPosition(part[3])} ${reversedPosition(part[4])}`;
  if(part[0]==='DOTS'&&part[1]==='O'&&part.length===4)return `DOTS O ${reversedPosition(part[2])} ${reversedPosition(part[3])}`;
  if(part[0]==='FLASHPOS'&&part[1]==='O'&&part.length===4)return `FLASHPOS O ${reversedPosition(part[2])} ${part[3]}`;
  if(part[0]==='CATCH'&&part[1]==='O'&&part.length===6)return `CATCH O ${reversedPosition(part[2])} ${part[3]} ${part[4]} ${reversedMask(part[5])}`;
  if(part[0]==='CATCH2'&&part.length===8)return `CATCH2 ${part[1]} ${part[2]} ${part[3]} ${reversedPosition(part[4])} ${part[5]} ${reversedMask(part[6])} ${part[7]}`;
  if(part[0]==='CONFIRM'&&part[1]==='O'&&part.length===3)return `CONFIRM O ${reversedPosition(part[2])}`;
  return value;
}

class SerialBridge{
  constructor(config={},onStatus=()=>{}){
    this.config=config;this.onStatus=onStatus;this.queue=[];this.sending=false;this.generation=0;this.stopped=false;
  }
  async start(){this.stopped=false;if(!this.config.enabled){this.onStatus({connected:false,path:'off'});return}await this.connect()}
  async find(){
    if(this.config.port&&this.config.port!=='auto')return this.config.port;
    const ports=await SerialPort.list(),match=ports.find(v=>/arduino|ch340|usb.serial|cp210/i.test(`${v.manufacturer||''} ${v.friendlyName||''}`));
    return(match||ports[0])?.path;
  }
  async connect(){
    if(this.stopped||this.connecting||this.port?.isOpen)return;this.connecting=true;
    try{
      const path=await this.find();if(!path)throw Error('COM not found');
      if(this.stopped)return;
      const port=this.port=new SerialPort({path,baudRate:this.config.baudRate||115200,autoOpen:false});
      port.on('close',()=>{if(!this.stopped){this.onStatus({connected:false,path});this.retry()}});port.on('error',error=>{if(!this.stopped){this.onStatus({connected:false,path,error:error.message});if(port.isOpen)port.close();this.retry()}});
      port.pipe(new ReadlineParser({delimiter:'\n'})).on('data',message=>{if(!this.stopped)this.onStatus({connected:true,path,message:message.trim()})});
      await new Promise((resolve,reject)=>port.open(error=>error?reject(error):resolve()));
      if(this.stopped){port.close();return}
      this.queue.length=0;this.generation++;
      this.onStatus({connected:true,path});this.send('HELLO');
    }catch(error){if(!this.stopped){this.onStatus({connected:false,error:error.message});this.retry()}}finally{this.connecting=false}
  }
  retry(){if(this.stopped||this.timer)return;this.timer=setTimeout(()=>{this.timer=null;this.connect()},3000)}
  send(command){
    const value=mirrorCommand(command);if(!value||this.stopped||!this.config.enabled)return;
    if(/^(?:CAL |CLEAR$|MODE (?:IDLE|READY|GAMEOVER|GAME\b))/.test(value)){this.queue.length=0;this.generation++}
    if(this.queue.length>=256)this.queue.shift();
    this.queue.push({value,generation:this.generation});this.flush();
  }
  flush(){
    if(this.sending||!this.port?.isOpen||!this.queue.length)return;
    const item=this.queue.shift();
    if(item.generation!==this.generation){this.flush();return}
    this.sending=true;
    this.port.write(`${item.value}\n`,()=>{
      this.port.drain(()=>setTimeout(()=>{this.sending=false;this.flush()},this.config.commandIntervalMs||12));
    });
  }
  async stop(){this.stopped=true;clearTimeout(this.timer);this.timer=null;this.queue.length=0;this.generation++;if(this.port?.isOpen)await new Promise(resolve=>this.port.close(()=>resolve()))}
}
module.exports={SerialBridge,mirrorCommand};
