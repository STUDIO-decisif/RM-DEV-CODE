'use strict';
class ArmBluetooth {
  constructor(onLoss) {
    this.onLoss = onLoss;
    this.decoder = new TextDecoder();
    this.queue = [];
    this.slew = new Map();
    this.lastSlew = -Infinity;
    this.sequence = 0;
    this.drive = null;
    this.lastDrive = -Infinity;
    this.servoDisabled = false;
  }
  async open() {
    if (!navigator.serial) throw Error('Use a desktop browser with Web Serial support.');
    this.port = await navigator.serial.requestPort({filters:[{bluetoothServiceClassId:0x1101}]});
    await this.port.open({baudRate:115200});
    this.writer=this.port.writable.getWriter();
    this.reader=this.port.readable.getReader();
    this.reading=this.receive();
    const nonce=crypto.getRandomValues(new Uint32Array(1))[0].toString(16).padStart(8,'0').toUpperCase();
    const pattern=new RegExp('^F4BT5/1 '+nonce+' (9600|115200|38400|19200|57600)$');
    for(let attempt=1;attempt<=18;attempt++) {
      try { await this.ask('\nBT5? '+nonce,line=>pattern.test(line),250); break; }
      catch(error) { if(this.closed || attempt===18 || error.message!=='F407 response timed out') throw error; }
    }
    try {await this.ask('XY?',line=>line==='XY/1');}
    catch {throw Error('No XY/1 response. Check the F407 dual-servo firmware.');}
    try {await this.ask('V?',line=>line==='V/1',250);this.supportsSlew=true;}
    catch {this.supportsSlew=false;}
    try {await this.ask('OFF?',line=>line==='OFF/1',250);this.supportsServoOff=true;}
    catch {this.supportsServoOff=false;}
    try {await this.ask('CAR?', line=>line==='CAR/1');}
    catch {throw Error('No CAR/1 response. Install the XNS_1 vehicle firmware.');}
    const initial=VehicleModel.motorFrame(this.sequence++,VehicleModel.zero);
    await this.ask(initial,line=>line==='D '+initial.slice(1,3));
    this.drive=this.lastDuty=VehicleModel.zero;
    this.lastDrive=performance.now();
    this.timer=setInterval(()=>void this.dispatch(),20);
  }
  async receive() {
    let buffer='';
    try {
      while(!this.closed) {
        const {value,done}=await this.reader.read();
        if(done) break;
        buffer+=this.decoder.decode(value,{stream:true});
        const lines=buffer.split('\n'); buffer=lines.pop();
        if(buffer.length>256) buffer='';
        for(const raw of lines) {
          const line=raw.trim();
          if(line==='ERR PAIR' || line==='ERR SLEW' || line==='ERR PWM') this.pending?.reject(Error('The controller rejected the servo command.'));
          else if(line.startsWith('ERR S1')) this.pending?.reject(Error('Update the firmware for the current control page.'));
          else if(line==='ERR DRIVE' || line==='ERR SYNC') this.pending?.reject(Error('Invalid motor command. Reconnect before enabling the motors.'));
          else if(this.pending?.match(line)) this.pending.resolve(line);
        }
      }
    } catch { /* The port can disappear during a pending read. */ }
    finally {
      this.reader.releaseLock();
      if(!this.closed) {
        this.lost=true;
        this.pending?.reject(Error('Bluetooth disconnected.'));
        this.onLoss('Bluetooth disconnected.');
      }
    }
  }
  ask(command,match,timeout=500) {
    if (this.closed || this.lost || this.closing) return Promise.reject(Error('Bluetooth is unavailable.'));
    return new Promise((resolve,reject)=>{
      this.queue.push({command,match,timeout,resolve,reject});
      void this.dispatch();
    });
  }
  setDrive(duty, urgent=false) {
    if (this.closed || this.lost) return;
    this.drive=duty;
    this.urgent ||= urgent;
    void this.dispatch();
  }
  async dispatch() {
    if (this.sending || this.closed || this.lost) return;
    if (this.closing) {
      const acknowledge=this.stopRequest;
      if (!acknowledge) return;
      this.stopRequest=null;
      this.sending=true;
      try {await this.exchange('STOP!',line=>line==='STOP OK',140);}
      catch { /* The board's heartbeat timeout covers a lost stop command. */ }
      finally {
        this.sending=false;
        acknowledge();
      }
      return;
    }
    const elapsed=performance.now()-this.lastDrive;
    const changed=this.drive?.some((value,i)=>value!==this.lastDuty?.[i]);
    if (this.drive && (this.urgent || elapsed>=95 || (changed && elapsed>=60))) {
      const duty=this.drive;
      const frame=VehicleModel.motorFrame(this.sequence++,duty);
      this.urgent=false;
      this.lastDrive=performance.now();
      this.sending=true;
      try {
        await this.exchange(frame,line=>line==='D '+frame.slice(1,3),185);
        this.lastDuty=duty;
      } catch(error) {
        this.lost=true;
        if(!this.closing) this.onLoss(error.message);
      } finally {
        this.sending=false;
      }
      void this.dispatch();
      return;
    }
    const holding=[...this.slew.values()].some(target=>target[0]===0);
    if (this.slew.size && (holding || (!this.queue.length && performance.now()-this.lastSlew>=25))) {
      const hex=(n,width)=>n.toString(16).toUpperCase().padStart(width,'0');
      const fields=Array.from({length:5},(_,i)=>{
        const target=this.slew.get(i+1);
        return target ? hex(target[0]/10,2)+hex(target[1]/10,3) : '00000';
      });
      this.slew.clear();
      this.lastSlew=performance.now();
      this.sending=true;
      try {await this.exchange('V'+fields.join(''),line=>line==='V OK',250);}
      catch(error) {
        this.lost=true;if(!this.closing)this.onLoss(error.message);
      }
      finally {this.sending=false;void this.dispatch();}
      return;
    }
    if (!this.queue.length) return;
    const next=this.queue.shift();
    this.sending=true;
    try {next.resolve(await this.exchange(next.command,next.match,next.timeout));}
    catch(error) {next.reject(error);}
    finally {this.sending=false;void this.dispatch();}
  }
  async exchange(command,match,timeout) {
    if(this.closed || this.pending) throw Error('Bluetooth is unavailable or busy.');
    let timer;
    const reply=new Promise((resolve,reject)=>{
      this.pending={match,resolve,reject};
      timer=setTimeout(()=>reject(Error('F407 response timed out')),timeout);
    });
    try {
      return (await Promise.all([reply,this.writer.write(new TextEncoder().encode(command+'\n'))]))[0];
    } finally {clearTimeout(timer); this.pending=null;}
  }
  async read(id) {
    const rx=new RegExp('^PWM '+id+' (\\d{1,3}) (\\d{1,4}) 20000$');
    const line=await this.ask('READ:'+id,s=>{
      const match=rx.exec(s);
      return match && Number(match[1])===Math.floor(Number(match[2])/10);
    });
    return Number(rx.exec(line)[2]);
  }
  async readReference(id) {
    const line=await this.ask('REF:'+id,value=>value.startsWith('REF '+id+' '),250);
    const pulse=Number(line.split(' ')[2]);
    return Number.isFinite(pulse)&&pulse>=500&&pulse<=2500?pulse:0;
  }
  async pair(channels,pulses) {
    if(this.servoDisabled) throw new DOMException('Servo PWM is disabled.','AbortError');
    const fields=channels.map((id,k)=>id+':'+String(pulses[k]).padStart(4,'0'));
    const command='P'+fields.join(',');
    await this.ask(command,line=>line==='OK '+command);
  }
  async setServo(id,pulse) {
    if(this.servoDisabled && pulse!==0) throw new DOMException('Servo PWM is disabled.','AbortError');
    const command='S'+id+':'+String(pulse);
    const reply='PWM '+id+' '+(pulse/10)+' '+pulse+' 20000';
    await this.ask(command,line=>line===reply);
  }
  async disableAllServos() {
    await this.ask('SOFF',line=>line==='SOFF OK');
  }
  setSlewTargets(channels,pulses,rates) {
    if(this.closed || this.closing || this.lost || !this.supportsSlew || this.servoDisabled) return;
    channels.forEach((id,i)=>{
      const pulse=Math.round(pulses[i]/10)*10;
      const rate=Math.max(10,Math.min(4000,Math.round(rates[i]/10)*10));
      this.slew.set(id,[pulse,rate]);
    });
    void this.dispatch();
  }
  holdSlew(channels=[1,2,3,4,5]) {
    if(!this.supportsSlew || this.closed || this.closing || this.lost) return;
    for(const id of channels) this.slew.set(id,[0,10]);
    void this.dispatch();
  }
  cancelServoMotion(kind) {
    if(!kind) this.holdSlew();
    for(const next of this.queue.filter(entry=>/^[PS][1-5]/.test(entry.command) &&
        (!kind || entry.command[0]===kind))) {
      this.queue.splice(this.queue.indexOf(next),1);
      next.reject(new DOMException('Queued servo command canceled.','AbortError'));
    }
  }
  async close() {
    if(this.closed || this.closing) return;
    this.closing=true;
    if(this.drive && !this.lost) {
      await new Promise(resolve=>{
        const timeout=setTimeout(resolve,245);
        this.stopRequest=()=>{clearTimeout(timeout);resolve();};
        void this.dispatch();
      });
    }
    this.closed=true;
    clearInterval(this.timer);
    this.stopRequest=null;
    for (const waiter of this.queue.splice(0)) waiter.reject(Error('Connection closed.'));
    this.pending?.reject(Error('Connection closed.'));
    if(this.reader) {
      try {await this.reader.cancel();} catch {}
      await this.reading;
    }
    if(this.writer) {
      try {await this.writer.abort();} catch {}
      this.writer.releaseLock();
    }
    try {await this.port?.close();} catch {}
  }
}
