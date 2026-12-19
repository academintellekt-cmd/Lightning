const fs=require('fs'),path=require('path'),{EventEmitter}=require('events');
const{validKey}=require('./gamepad-input');
// The second 16-button half is mounted mirrored. The serial bridge reverses
// only the physical LED positions; game/input slots stay logical (1-32).
const mirrorSlot=slot=>slot>=16&&slot<32?47-slot:slot;
class Technician extends EventEmitter{
  constructor({file,port='auto'}={}){
    super();this.file=file;this.settings={ledPort:port,buttons:null,language:'ru',mappingVersion:2,ledFlip:false};this.staff=null;this.blocked=false;this.calibration=null;this.error='';this.ports=[];this.led={connected:false};this.counters=Array(32).fill(0);this.active=[];this.devices=[];this.initialized=false;this.sideTest=null;
    if(file&&fs.existsSync(file))try{
      const saved=JSON.parse(fs.readFileSync(file,'utf8'));saved.language=saved.language||'ru';saved.ledFlip=saved.ledFlip===true;this.validate(saved);this.settings={...this.settings,...saved};
      // Files written by the interim builds stored the second half by physical
      // slot. Convert them once to the logical order used by the game and UI.
      if(Array.isArray(saved.buttons)&&saved.mappingVersion!==2){
        const old=saved.buttons;this.settings.buttons=old.map((_,i)=>old[mirrorSlot(i)]);this.settings.mappingVersion=2;
        try{this.save({mappingVersion:2})}catch{this.error='SETTINGS_INVALID'}
      }
    }catch{this.error='SETTINGS_INVALID'}
  }
  validate(s){
    if(!/^(off|auto|COM[1-9]\d*)$/i.test(s.ledPort))throw Error('INVALID_PORT');
    if(s.buttons!==null&&(!Array.isArray(s.buttons)||s.buttons.length!==32||new Set(s.buttons).size!==32||s.buttons.some(k=>!validKey(k))))throw Error('INVALID_BUTTONS');
    if(!['ru','en','de','fr','zh','ja'].includes(s.language))throw Error('INVALID_LANGUAGE');
    if(typeof s.ledFlip!=='boolean')throw Error('Invalid flip');
  }
  save(patch){
    const next={...this.settings,...patch};this.validate(next);
    if(this.file){fs.mkdirSync(path.dirname(this.file),{recursive:true});const tmp=this.file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(next,null,2)+'\n');fs.renameSync(tmp,this.file)}
    this.settings=next;
  }
  snapshot(){return{staff:this.staff,blocked:this.blocked,settings:this.settings,calibration:this.calibration,error:this.error,ports:this.ports,led:this.led,counters:[...this.counters],devices:this.devices,sideTest:this.sideTest}}
  publish(){this.emit('change',this.snapshot())}
  cancel(){this.calibration=null;this.emit('calibrate',-1)}
  gateway({staff=null,blocked=false,error=''}){
    const wasActive=!!this.staff,wasBlocked=this.blocked,entered=!this.staff&&staff?.role==='technician';this.staff=staff?.role==='technician'?staff:null;this.blocked=!!blocked;this.error=error;
    if(!this.staff){this.sideTest=null;if(wasActive||this.calibration||wasBlocked!==this.blocked)this.cancel()};
    if(entered){this.counters.fill(0);this.emit('enter');this.emit('calibrate',-1)}
    this.publish();
  }
  ledStatus(status){
    this.led=status;
    if(!status.connected&&this.calibration){this.cancel();this.error='LED_NOT_CONNECTED'}
    this.publish();
  }
  input(frame){
    if(!frame||!Array.isArray(frame.active)||!Array.isArray(frame.devices)||frame.active.length>256||frame.devices.length>16||frame.active.some(k=>!validKey(k)))return;
    const active=[...new Set(frame.active)],previous=this.active,devices=frame.devices;
    const disconnected=this.devices.some(d=>!devices.includes(d));
    this.active=active;this.devices=devices;
    if(!this.initialized){this.initialized=true;this.publish();return}
    const pressed=active.filter(k=>!previous.includes(k));
    if(this.calibration){
      const c=this.calibration;
      if(disconnected){this.cancel();this.error='USB_CONTROLLER_LOST'}
      else{
        const blocked=(c.blocked||[]).filter(k=>active.includes(k));c.blocked=blocked;
        if(pressed.some(k=>c.buttons.includes(k)))this.error='SENSOR_USED';
        const candidate=pressed.find(k=>!c.buttons.includes(k)&&!blocked.includes(k));
        if(candidate){
          const buttons=[...c.buttons];buttons[c.channel]=candidate;this.error='';
          if(c.channel===31){this.save({buttons,mappingVersion:2});this.calibration=null;this.emit('calibrate',-1)}
          else{this.calibration={channel:c.channel+1,buttons,blocked};this.emit('calibrate',c.channel+1)}
        }
      }
      this.publish();return;
    }
    for(const key of pressed){
      const slot=this.settings.buttons?.indexOf(key)??-1;if(slot<0)continue;
      if(this.staff){this.counters[slot]++;this.emit('pulse',slot)}
      else if(!this.blocked)this.emit('hit',Math.floor(slot/16),slot%16+1);
    }
    if(this.staff||disconnected||devices.length!==this.lastDeviceCount)this.publish();this.lastDeviceCount=devices.length;
  }
  command(x){
    if(!this.staff)throw Error('STAFF_REQUIRED');this.error='';
    if(x.type==='calibrate'){
      if(!this.led.connected)throw Error('LED_NOT_CONNECTED');
      this.calibration={channel:0,buttons:Array(32).fill(null),blocked:[...this.active]};this.emit('calibrate',0);
    }else if(x.type==='cancel')this.cancel();
    else if(x.type==='port'){this.save({ledPort:String(x.port).trim().toUpperCase().replace(/^OFF$/,'off').replace(/^AUTO$/,'auto')});this.cancel();this.emit('port',this.settings.ledPort)}
    else if(x.type==='language')this.save({language:x.language});
    else if(x.type==='flip'){this.save({ledFlip:!!x.value,buttons:null});this.emit('flip',this.settings.ledFlip)}
    else if(x.type==='side-test'){this.sideTest=['left','right'].includes(x.side)?x.side:null;this.emit('side-test',this.sideTest)}
    else if(x.type==='ports')this.emit('ports');
    else if(x.type==='test'){
      if(this.calibration)throw Error('CALIBRATION_ACTIVE');
      if(!Number.isInteger(x.slot)||x.slot<0||x.slot>=32)throw Error('INVALID_LED');this.emit('pulse',x.slot);
    }else if(['close','block','unblock'].includes(x.type))this.emit('gateway-command',x.type);
    else throw Error('UNKNOWN_COMMAND');
    this.publish();return this.snapshot();
  }
}
module.exports={Technician,mirrorSlot};
