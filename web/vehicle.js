'use strict';

const VehicleConsole = (() => {
  const id = name => document.getElementById(name);
  const settings = id('vehicle-config-dialog');
  const directDialog = id('direct-servo-dialog');
  const directButton = id('direct-servo');
  const directRows = id('direct-servo-rows');
  const directStatus = id('direct-servo-status');
  const directOffAll = id('direct-servo-off-all');
  const status = id('vehicle-status');
  const enable = id('motor-enable');
  const servoEnable = id('servo-enable');
  const maxDuty = id('drive-max-duty');
  const maxClimbDuty = id('climb-max-duty');
  const servoSpeeds = document.querySelectorAll('[data-servo-speed]');
  const mineralSpeed=id('mineral-speed');
  const storageKey = 'rm-vehicle-xns1';
  const baseCacheKey=storageKey+'-base-pwm';
  let baseCache;
  let config = structuredClone(VehicleModel.defaults);
  let link = null;
  let enabled = false;
  let x = 0, y = 0, yaw = 0, lift = 0;
  let auxiliary = {};
  let armChannels = [];
  let recordedHome = [];
  let directSession = null;
  let frame = 0, time = 0, nextAxis = 0, inFlight = false;

  const report = (message, warning=false) => {
    status.value = message;
    status.classList.toggle('warn', warning);
  };

  function drive(urgent=false) {
    const duty = link && enabled ? VehicleModel.mix(x, y, yaw, lift, config) : VehicleModel.zero;
    id('wheel-output').value = duty.slice(0,6).join(' · ');
    id('lift-output').value = duty.slice(6).join(' · ');
    if(link && enabled) link.setDrive(duty,urgent);
  }

  function paintMaxDuty() {
    maxDuty.value = config.maxDrive;
    id('drive-max-duty-value').value = config.maxDrive + '%';
    maxClimbDuty.value = config.liftDuty;
    id('climb-max-duty-value').value = config.liftDuty + '%';
  }

  maxDuty.addEventListener('input', () => {
    config.maxDrive = maxDuty.valueAsNumber;
    paintMaxDuty();
    drive();
  });
  function saveSettings() {
    try { localStorage.setItem(storageKey, JSON.stringify(config)); }
    catch(error) { report(error.message, true); }
  }
  maxDuty.addEventListener('change', saveSettings);
  maxClimbDuty.addEventListener('input',()=>{
    config.liftDuty=maxClimbDuty.valueAsNumber;
    paintMaxDuty();
    drive();
  });
  maxClimbDuty.addEventListener('change',saveSettings);

  function paintMineralSpeed() {
    mineralSpeed.value=config.mineralRate;
    id('mineral-speed-value').value=Math.round(config.mineralRate)+' µs/s';
  }
  mineralSpeed.addEventListener('input',()=>{config.mineralRate=mineralSpeed.valueAsNumber;paintMineralSpeed();});
  mineralSpeed.addEventListener('change',saveSettings);
  function paintServoSpeed(input) {
    const name=input.dataset.servoSpeed;
    const rate = name==='shoulder' ? config.armRates[0] :
      name==='elbow' ? config.armRates[1] : config.aux[name].rate;
    const label = Math.round(rate) + ' µs/s';
    input.value = rate;
    id(input.id+'-value').value = label;
    input.setAttribute('aria-valuetext',label);
  }
  for (const input of servoSpeeds) {
    input.addEventListener('input', () => {
      const name = input.dataset.servoSpeed;
      const rate=Math.round(input.valueAsNumber);
      if(name==='shoulder' || name==='elbow') {
        config.armRates[name==='shoulder'?0:1]=rate;
        ServoMotion.setArmRates(config.armRates);
        document.dispatchEvent(new Event('vehicle-arm-speed'));
      } else {
        const axis=auxiliary[name];
        axis.settings.rate=rate;
        axis.settings.acceleration=name==='bucket'?VehicleModel.defaults.aux.bucket.acceleration:Math.max(1200,rate*3);
        if(axis.requested) {
          axis.model.replan();
          axis.sentGoal=null;
        }
      }
      paintServoSpeed(input);
    });
    input.addEventListener('change', saveSettings);
  }

  function stopMotors() {
    enabled = false;
    enable.setAttribute('aria-pressed','false');
    enable.textContent = 'Enable Motors';
    x = y = yaw = lift = 0;
    document.dispatchEvent(new Event('vehicle-reset-motors'));
    link?.setDrive(VehicleModel.zero,true);
    drive();
  }

  function paintServo(name, sync=false) {
    const axis = auxiliary[name];
    if(name==='base') {
      if(sync) {
        const ratio=(axis.goal-axis.settings.min)/(axis.settings.max-axis.settings.min);
        document.dispatchEvent(new CustomEvent('vehicle-base-pose',{
          detail:axis.settings.reverse ? 1-ratio : ratio
        }));
      }
      return;
    }
    const control = document.querySelector('[data-servo='+name+']');
    const input = control.querySelector('input');
    const output = control.querySelector('output');
    const {min,max,reverse}=axis.settings;
    if(sync) {
      input.min=min;
      input.max=max;
      input.value=reverse ? max+min-axis.goal : axis.goal;
    }
    output.value = link && !axis.ack ? '—' : axis.display;
  }

  function validBasePulse(params,pulse) {
    return Number.isFinite(pulse) && pulse>=params.min && pulse<=params.max && pulse%10===0;
  }
  function cachedBasePulse(params) {
    if(baseCache===undefined) {
      try {baseCache=JSON.parse(localStorage.getItem(baseCacheKey));}
      catch {baseCache=null;}
    }
    return baseCache?.channel===params.channel && validBasePulse(params,baseCache.pulse) ? baseCache.pulse : 0;
  }
  function rememberBasePulse(params,pulse) {
    pulse=Math.round(pulse/10)*10;
    if(!validBasePulse(params,pulse) || cachedBasePulse(params)===pulse) return;
    baseCache={channel:params.channel,pulse};
    try {localStorage.setItem(baseCacheKey,JSON.stringify(baseCache));} catch {}
  }
  function baseInitialPulse(params) {
    return cachedBasePulse(params) || (params.reverse ? params.min : params.max);
  }
  function resetAux(pulses=[],baseReference=0) {
    for (const name of VehicleModel.auxNames) {
      const params = config.aux[name];
      const ack = pulses[params.channel-1] || 0;
      if(name==='base' && (ack || baseReference)) rememberBasePulse(params,ack || baseReference);
      const initialPulse=name==='base' ? baseInitialPulse(params) : params.start;
      const goal = VehicleModel.clamp(ack || initialPulse,params.min,params.max);
      auxiliary[name] = {
        settings: params, ack, initialPulse, goal, display: goal, requested: false,
        model: new ServoMotion.AuxiliaryMotion(goal,params), lastSent: -Infinity
      };
      paintServo(name,true);
    }
  }

  function stopAux() {
    if(frame) cancelAnimationFrame(frame);
    frame = 0;
    for(const name of VehicleModel.auxNames) {
      const axis = auxiliary[name];
      const wasMoving=axis.requested;
      axis.requested = false;
      axis.goal = VehicleModel.clamp(link?.supportsSlew ? axis.display : axis.ack || axis.display,axis.settings.min,axis.settings.max);
      if(name==='base' && (wasMoving || axis.ack)) {
        rememberBasePulse(axis.settings,axis.goal);
        if(!axis.ack) axis.initialPulse=baseInitialPulse(axis.settings);
      }
      axis.model.reset(axis.goal);
      paintServo(name,true);
    }
  }

  function schedule() {
    if(frame) return;
    time = performance.now();
    frame = requestAnimationFrame(tick);
  }

  function tick(now) {
    frame = 0;
    const dt = Math.min(.035,Math.max(0,(now-time)/1000));
    time = now;
    let more = false;
    for (const name of VehicleModel.auxNames) {
      const axis = auxiliary[name];
      if(!axis.requested) continue;
      if(!link || axis.ack) axis.display = axis.model.advance(dt);
      if(link?.supportsSlew && axis.ack) {
        if(axis.sentGoal !== axis.goal) {
          link.setSlewTargets([axis.settings.channel],[axis.goal],[axis.settings.rate]);
          axis.sentGoal=axis.goal;
        }
        if(!axis.model.segments.length) axis.requested=false;
      }
      if(!link && axis.display===axis.goal && !axis.model.segments.length) axis.requested=false;
      if(name==='base' && !axis.requested) rememberBasePulse(axis.settings,axis.display);
      paintServo(name);
      more ||= axis.requested;
    }
    if(link && !inFlight) {
      for(let i=0;i<VehicleModel.auxNames.length;i++) {
        const index=(nextAxis+i)%VehicleModel.auxNames.length;
        const name=VehicleModel.auxNames[index];
        const axis=auxiliary[name];
        if(!axis.requested) continue;
        if(link.supportsSlew && axis.ack) continue;
        if(axis.ack===axis.goal && !axis.model.segments.length) {
          axis.requested=false;
          continue;
        }
        const {rate}=axis.settings;
        const budget=Math.floor((now-axis.lastSent)*rate/10000)*10;
        const burst=Math.max(10,Math.floor(rate*.10/10)*10);
        const change=axis.display-axis.ack;
        const pulse=axis.ack ? axis.ack + Math.sign(change)*Math.min(Math.abs(change),budget,burst) : axis.initialPulse;
        if(!axis.ack || pulse!==axis.ack) {
          nextAxis=(index+1)%VehicleModel.auxNames.length;
          void sendServo(link,name,axis,pulse);
          break;
        }
      }
    }
    if(more) frame=requestAnimationFrame(tick);
  }

  async function sendServo(active,name,axis,pulse) {
    inFlight = true;
    axis.lastSent = performance.now();
    try {
      const initial = !axis.ack;
      await active.setServo(axis.settings.channel,pulse);
      if (active!==link) return;
      axis.ack=pulse;
      if(name==='base') rememberBasePulse(axis.settings,pulse);
      if(initial || !axis.requested) {
        axis.model.reset(pulse);
        if(axis.requested) axis.model.retarget(axis.goal);
        else axis.goal=pulse;
      }
      paintServo(name,!axis.requested);
    } catch(error) {
      if(active===link && error.name!=='AbortError') active.onLoss(error.message);
    } finally {
      if(active===link) inFlight=false;
    }
  }

  function moveAux(name,value) {
    const axis = auxiliary[name];
    if(link?.servoDisabled) {paintServo(name,true);return;}
    const {min,max,reverse}=axis.settings;
    if(link && axis.ack && (axis.ack<min || axis.ack>max)) {
      report('PWM is outside the calibrated range.',true);
      return;
    }
    const raw=name==='base' ? min+value*(max-min) : value;
    const target=Math.round((reverse ? min+max-raw : raw)/10)*10;
    axis.goal = VehicleModel.clamp(target,min,max);
    axis.model.retarget(axis.goal);
    axis.requested = true;
    schedule();
  }

  document.addEventListener('vehicle-input',event=>{
    const {control,value,urgent}=event.detail;
    if(settings.open || id('arm-settings').open) return;
    if(control==='shoulder' || control==='elbow') return;
    if(control!=='translation' && control!=='direction') {moveAux(control,value);return;}
    if(!link || !enabled || document.hidden) return;
    if(!Array.isArray(value) || value.length!==2 || !value.every(Number.isFinite)) return;
    if(control==='translation') [x,y]=value;
    else [yaw,lift]=value;
    drive(urgent);
  });

  function stopAll() {
    stopMotors();
    link?.cancelServoMotion();
    stopAux();
    document.dispatchEvent(new Event('vehicle-stop-arm'));
  }

  function directMessage(message, warning=false) {
    directStatus.value=message;
    directStatus.classList.toggle('warn',warning);
  }

  function paintDirectButtons(session) {
    for(const button of directRows.querySelectorAll('button')) {
      button.disabled=session.sending || !session.ready ||
        (button.classList.contains('servo-off') && !session.active.supportsServoOff) ||
        (button.type==='submit' && session.active.servoDisabled);
    }
    directOffAll.disabled=session.sending || !session.ready || !session.active.supportsServoOff;
    id('direct-servo-close').disabled=session.sending;
  }

  function recordDirectPWM(channel,axis,pulse) {
    if(axis) {
      const state=auxiliary[axis];
      state.requested=false;
      state.sentGoal=undefined;
      state.ack=pulse;
      if(pulse) {
        state.goal=state.display=pulse;
        if(axis==='base') rememberBasePulse(state.settings,pulse);
      } else {
        state.initialPulse=axis==='base' ? baseInitialPulse(state.settings) : state.settings.start;
        state.goal=state.display=state.initialPulse;
      }
      state.model.reset(state.goal);
      paintServo(axis,true);
    }
    id('direct-current-'+channel).value=pulse || 'Off';
  }

  async function openDirectServo() {
    if(!link || directDialog.open) return;
    const active=link;
    const session={active, sending:false, ready:false};
    const roles=Object.fromEntries(armChannels.map((channel,index)=>[channel,index===0?'Shoulder':'Elbow']));
    const names={base:'Base',grip:'Gripper',bucket:'Bucket'};
    const axes=new Map(VehicleModel.auxNames.map(name=>[config.aux[name].channel,name]));
    session.axes=axes;
    stopAll();
    id('console-setting').hidePopover();
    directSession=session;
    directRows.replaceChildren();
    for(let channel=1;channel<=5;channel++) {
      const axis=axes.get(channel);
      const label=roles[channel] || names[axis] || 'Servo';
      const {min,max}=axis ? config.aux[axis] : {min:500,max:2500};
      const row=document.createElement('form');
      row.className='direct-servo-row';
      row.innerHTML='<label for="direct-pwm-'+channel+'">S'+channel+' '+label+'</label>'+
        '<output id="direct-current-'+channel+'" aria-label="S'+channel+' current PWM">—</output>'+
        '<input id="direct-pwm-'+channel+'" type="number" min="'+min+'" max="'+max+'" step="10" '+
        'inputmode="numeric" placeholder="µs" aria-label="S'+channel+' target PWM in microseconds" required>'+
        '<button type="submit" disabled>Send</button>'+
        '<button type="button" class="servo-off" aria-label="Disable S'+channel+' PWM" disabled>Off</button>';
      row.addEventListener('submit',event=>{
        event.preventDefault();
        void sendDirectServo(session,channel,axis,row);
      });
      row.querySelector('.servo-off').addEventListener('click',()=>void sendDirectServo(session,channel,axis,row,true));
      directRows.append(row);
    }
    paintDirectButtons(session);
    directDialog.showModal();
    directMessage('Reading the five PWM outputs…');
    try {
      let filledHome=false;
      for(let channel=1;channel<=5;channel++) {
        if(directSession!==session) return;
        const pulse=await active.read(channel);
        if(directSession!==session) return;
        id('direct-current-'+channel).value=pulse || 'Off';
        if(channel===config.aux.base.channel && pulse) rememberBasePulse(config.aux.base,pulse);
        const reference=recordedHome[armChannels.indexOf(channel)];
        if(pulse || reference) id('direct-pwm-'+channel).value=pulse || reference;
        if(!pulse && reference) filledHome=true;
      }
      session.ready=true;
      paintDirectButtons(session);
      directMessage(filledHome?'Recorded home filled for inactive arm channels. Press Send to apply.'
        :active.supportsServoOff?'PWM in µs · 10 µs increments':'PWM Off requires the updated F407 firmware.');
    } catch(error) {
      if(directSession===session) directMessage(error.message,true);
    }
  }

  async function sendDirectServo(session,channel,axis,row,off=false) {
    const {active}=session;
    if(link!==active || directSession!==session || session.sending || !session.ready ||
        (off && !active.supportsServoOff) || (!off && active.servoDisabled)) return;
    const input=row.querySelector('input');
    if(!off && !input.reportValidity()) return;
    const pulse=off?0:input.valueAsNumber;
    session.sending=true;
    paintDirectButtons(session);
    if(armChannels.includes(channel)) document.dispatchEvent(new Event('vehicle-direct-arm'));
    directMessage('Sending S'+channel+'…');
    try {
      await active.setServo(channel,pulse);
      if(link!==active || directSession!==session) return;
      recordDirectPWM(channel,axis,pulse);
      directMessage(pulse?'S'+channel+' acknowledged '+pulse+' µs':'S'+channel+' PWM disabled.');
    } catch(error) {
      if(directSession===session) directMessage(error.message,true);
    } finally {
      session.sending=false;
      if(directSession===session) paintDirectButtons(session);
    }
  }

  directOffAll.onclick=async()=>{
    const session=directSession;
    if(!session?.ready || session.sending || !session.active.supportsServoOff || link!==session.active) return;
    session.sending=true;
    paintDirectButtons(session);
    document.dispatchEvent(new Event('vehicle-direct-arm'));
    directMessage('Disabling all servo PWM…');
    try {
      await session.active.disableAllServos();
      if(directSession!==session || link!==session.active) return;
      for(let channel=1;channel<=5;channel++) recordDirectPWM(channel,session.axes.get(channel),0);
      directMessage('All five servo PWM outputs disabled.');
    } catch(error) {
      if(directSession===session) directMessage(error.message,true);
    } finally {
      session.sending=false;
      if(directSession===session) paintDirectButtons(session);
    }
  };

  directButton.onclick=()=>void openDirectServo();
  function paintServoEnable() {
    const disabled=!!link?.servoDisabled;
    servoEnable.disabled=!link?.supportsServoOff;
    servoEnable.textContent=disabled?'Enable Servo':'Disable Servo';
    servoEnable.setAttribute('aria-pressed',String(disabled));
  }
  servoEnable.onclick=async()=>{
    const active=link;
    if(!active?.supportsServoOff) return;
    if(active.servoDisabled) {
      active.servoDisabled=false;
      paintServoEnable();
      document.dispatchEvent(new Event('vehicle-servo-state'));
      report('Servo control enabled.');
      return;
    }
    active.servoDisabled=true;
    paintServoEnable();
    servoEnable.disabled=true;
    active.cancelServoMotion();
    stopAux();
    document.dispatchEvent(new Event('vehicle-direct-arm'));
    document.dispatchEvent(new Event('vehicle-servo-state'));
    try {
      await active.disableAllServos();
      if(link!==active) return;
      resetAux();
      report('All five servo PWM outputs disabled.');
    } catch(error) {
      if(link===active) {
        report(error.message,true);
        active.onLoss(error.message);
      }
    } finally {
      paintServoEnable();
    }
  };
  id('direct-servo-close').onclick=()=>directDialog.close();
  directDialog.addEventListener('cancel',event=>{if(directSession?.sending) event.preventDefault();});
  directDialog.addEventListener('close',()=>{
    directSession=null;
    directOffAll.disabled=true;
    id('direct-servo-close').disabled=false;
  });
  id('vehicle-stop').onclick=stopAll;
  window.addEventListener('blur',stopAll);
  window.addEventListener('pagehide',stopAux);
  document.addEventListener('visibilitychange',()=>{if(document.hidden) stopAll();});
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape' && !settings.open && !id('arm-settings').open) stopAll();
  });

  enable.onclick=()=>{
    if(!link) return;
    if(enabled) {stopMotors();return;}
    stopMotors();
    enabled=true;
    enable.setAttribute('aria-pressed','true');
    enable.textContent='Disable Motors';
  };

  id('vehicle-settings').onclick=()=>{
    if(link) {report('Disconnect Bluetooth before editing vehicle settings.',true);return;}
    stopAll();
    id('console-setting').hidePopover();
    id('vehicle-config').value=JSON.stringify(config,null,2);
    id('vehicle-config-error').value='';
    settings.showModal();
  };
  id('vehicle-cancel').onclick=()=>settings.close();
  id('vehicle-apply').onclick=()=>{
    try {
      const next=VehicleModel.validate(JSON.parse(id('vehicle-config').value));
      next.version=VehicleModel.defaults.version;
      localStorage.setItem(storageKey,JSON.stringify(next));
      config=next;
      ServoMotion.setArmRates(config.armRates);
      paintMaxDuty();
      paintMineralSpeed();
      servoSpeeds.forEach(paintServoSpeed);
      resetAux();
      drive();
      settings.close();
      report('Vehicle settings saved.');
    } catch(error) {id('vehicle-config-error').value=error.message;}
  };
  try {
    const saved=JSON.parse(localStorage.getItem(storageKey));
    if(saved) {
      if ((saved.version ?? 0) < 12 && saved.aux?.bucket) {
        const {min,max,start}=VehicleModel.defaults.aux.bucket;
        Object.assign(saved.aux.bucket,{min,max,start,acceleration:VehicleModel.defaults.aux.bucket.acceleration});
        saved.aux.bucket.rate=Math.min(saved.aux.bucket.rate??VehicleModel.defaults.aux.bucket.rate,VehicleModel.defaults.aux.bucket.rate);
      }
      if ((saved.version ?? 0) < 9 && saved.aux?.grip) {
        const grip=saved.aux.grip;
        grip.min=VehicleModel.defaults.aux.grip.min;
        grip.max=VehicleModel.defaults.aux.grip.max;
        grip.start=VehicleModel.clamp(grip.start,grip.min,grip.max);
      }
      if ((saved.version ?? 0) < 10 && saved.aux?.base) {
        const base=saved.aux.base;
        base.start=base.reverse ? base.min : base.max;
      }
      if ((saved.version ?? 0) < 11) {
        saved.mineralRate=Math.min(saved.mineralRate ?? VehicleModel.defaults.mineralRate,VehicleModel.defaults.mineralRate);
      }
      config=VehicleModel.validate(saved);
      const oldDefaults = [['grip',500,1600], ['bucket',360,1200]];
      if (config.version === undefined) oldDefaults.push(['base',360,1200]);
      const previousVersion = config.version ?? 0;
      if (previousVersion < 2) {
        for (const [name,rate,acceleration] of oldDefaults) {
          const axis=config.aux[name];
          if (axis.rate !== rate || axis.acceleration !== acceleration) continue;
          axis.rate=VehicleModel.defaults.aux[name].rate;
          axis.acceleration=VehicleModel.defaults.aux[name].acceleration;
        }
      }
      if (previousVersion < 3 && config.wheels.every((channel,i)=>channel===i+1)) {
        const wheels = [...VehicleModel.defaults.wheels];
        // Keep each physical motor's polarity and gain when its wheel role changes.
        config.wheelSigns = wheels.map(channel=>config.wheelSigns[channel-1]);
        config.wheelGains = wheels.map(channel=>config.wheelGains[channel-1]);
        config.wheels = wheels;
      }
      config.version=VehicleModel.defaults.version;
      if (previousVersion < config.version) saveSettings();
    }
  } catch(error) {report(error.message,true);}
  paintMaxDuty();
  ServoMotion.setArmRates(config.armRates);
  paintMineralSpeed();
  servoSpeeds.forEach(paintServoSpeed);
  resetAux();
  drive();

  return {
    report,
    armRates() { return [...config.armRates]; },
    mineralRates() { return [config.mineralRate,config.mineralRate]; },
    baseChannel() {return config.aux.base.channel;},
    baseJogRate() {
      const {min,max,rate}=config.aux.base;
      return 180 * rate / (max-min);
    },
    checkChannels(channels) {VehicleModel.validate(config,channels);},
    attach(active,pulses,channels,home,baseReference=0) {
      stopAux();
      link=active;
      armChannels=channels;
      recordedHome=home;
      directButton.disabled=false;
      paintServoEnable();
      inFlight=false;
      resetAux(pulses,baseReference);
      stopMotors();
      enable.disabled=false;
      report('Bluetooth connected.');
    },
    detach(message) {
      stopAll();
      link=null;
      paintServoEnable();
      directButton.disabled=true;
      directSession=null;
      if(directDialog.open) directDialog.close();
      enable.disabled=true;
      resetAux();
      if(message) report(message);
    }
  };
})();
