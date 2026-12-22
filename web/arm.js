'use strict';
(() => {
  const id=name=>document.getElementById(name);
  const plane=id('arm-plane'), panel=plane.closest('section'), ctx=plane.getContext('2d');
  const status=id('arm-status'), settings=id('arm-settings'), preset=id('arm-preset');
  const mineralButtons=document.querySelectorAll('[data-arm-pwm]');
  const homeButton=id('home-shortcut');
  const key='rm-planar-v25-en';
  const legacyPresets = {
    '起始':'Home', '预抓':'Approach', '抓取':'Grip', '抬升':'Lift', '存放':'Stow'
  };
  const maxFrameSeconds=.03;
  let config,pose,goal,link,ready=false,transition=false,drag=null;
  let armReady=false,needsHome=false;
  let pending=null,transform,workspace,workspaceLayer,motion,modeledPose=null;
  let dragFrame=0,dragTarget=null;
  let animationFrame=null,frameTime=null,inFlight=null,lastSend=-Infinity,lastChange=[-Infinity,-Infinity];
  const tell=(message,warn=false)=>{
    status.textContent=message;
    status.classList.toggle('warn',warn);
    if(warn && !panel.classList.contains('expanded')) VehicleConsole.report(message,true);
  };
  function validate(c) {
    if(c && c.elbowDirectionVersion!==1 && Array.isArray(c.elbowMap)) {
      const map=c.elbowMap;
      const first=map[0]?.[1],last=map.at(-1)?.[1];
      if(first<last) {
        const home=Math.min(last,Math.max(first,PlanarArm.recordedHomePWM[1]));
        if(home>first && home<last) {
          c={...c,elbowMap:map.map(([angle,pwm])=>[angle,10*Math.round((pwm<home
            ? home+(home-pwm)*(last-home)/(home-first)
            : home-(pwm-home)*(home-first)/(last-home))/10)])};
        } else c={...c,elbowMap:map.map(([angle,pwm])=>[angle,first+last-pwm])};
      }
      c={...c,elbowDirectionVersion:1};
    }
    if(c?.positions && typeof c.positions==='object' && !Array.isArray(c.positions)) {
      const positions={...c.positions};
      for(const [legacy,name] of Object.entries(legacyPresets)) {
        if(!Object.hasOwn(positions,legacy)) continue;
        if(!Object.hasOwn(positions,name)) positions[name]=positions[legacy];
        delete positions[legacy];
      }
      c={...c,positions};
    }
    PlanarArm.configure(c);
    for(const p of Object.values(c.positions)) if(p) PlanarArm.solve(c,...p);
    return c;
  }
  function reset(c) {
    config=c;invalid=false;
    workspace=PlanarArm.workspace(config,20);
    workspaceLayer=null;
    pose=PlanarArm.solve(c,...c.positions.Home);
    motion=new ServoMotion.Motion(pose.pulses);
    goal={x:c.positions.Home[0],y:c.positions.Home[1]};
    preset.replaceChildren();
    for(const [name,p] of Object.entries(c.positions)) {
      const option=new Option(p?name:name+' (unset)',name);
      option.disabled=!p; preset.add(option);
    }
    writeTarget(goal); draw();
    syncArmSliders(pose.pulses);
  }
  function writeTarget(p) {
    id('arm-x').value=p.x.toFixed(1); id('arm-y').value=p.y.toFixed(1);
    for(const axis of ['x','y']) {
      const channel=document.querySelector('[data-coordinate='+axis+']');
      const input=channel.querySelector('input');
      const lo=Math.floor(workspace.bounds[axis==='x'?'minX':'minY']);
      const hi=Math.ceil(workspace.bounds[axis==='x'?'maxX':'maxY']);
      input.min=lo;input.max=hi;input.value=Math.round(p[axis]);
      channel.querySelector('output').value=input.value;
    }
  }
  function syncArmSliders(pulses) {
    for(const [i,name] of ['shoulder','elbow'].entries()) {
      const channel=document.querySelector('[data-servo='+name+']');
      const input=channel.querySelector('input');
      const map=i===0?config.shoulderMap:config.elbowMap;
      const limits=map.map(point=>point[1]);
      input.min=Math.min(...limits);input.max=Math.max(...limits);
      input.value=Math.round(pulses[i]/10)*10;
      channel.querySelector('output').value=input.value;
    }
  }
  // The rear shoulder link is a drawing offset, not an extra tool length.
  const background='#003c08', blue='#008dff', green='#00bd51', gold='#eddf8a';
  const orange=getComputedStyle(document.documentElement).getPropertyValue('--orange').trim();
  let invalid=false, generation=0;
  function paintWorkspace(width,height,w,h,screen,scaleX,scaleY) {
    const layer=document.createElement('canvas');
    layer.width=w;layer.height=h;
    const grid=layer.getContext('2d');
    grid.scale(w/width,h/height);
    const {minX,maxX,minY,maxY}=workspace.bounds;
    const gridStep=scale=>[25,50,100,200,500].find(step=>step*scale>=30)||1000;
    const stepX=gridStep(scaleX), stepY=gridStep(scaleY);
    const [ox,oy]=screen([0,0]);
    grid.font='10px system-ui,sans-serif';
    grid.fillStyle='#aec7a8';
    for(let x=Math.ceil((minX-40)/stepX)*stepX;x<=maxX;x+=stepX) {
      if(!x) continue;
      const [sx]=screen([x,0]);
      grid.beginPath();grid.moveTo(sx,0);grid.lineTo(sx,height);
      grid.strokeStyle='#ebfada20';grid.stroke();
      if(sx>14&&sx<width-19) grid.fillText(String(x),sx+2,Math.min(height-4,oy+13));
    }
    for(let y=Math.ceil(minY/stepY)*stepY;y<=maxY+40;y+=stepY) {
      if(!y) continue;
      const [,sy]=screen([0,y]);
      grid.beginPath();grid.moveTo(0,sy);grid.lineTo(width,sy);
      grid.strokeStyle='#ebfada20';grid.stroke();
      if(sy>16&&sy<height-12) grid.fillText(String(y),Math.max(4,ox-29),sy-3);
    }
    grid.beginPath();grid.moveTo(0,oy);grid.lineTo(width,oy);grid.moveTo(ox,0);grid.lineTo(ox,height);
    grid.strokeStyle='#ebfada65';grid.stroke();
    grid.fillText('X/mm',width-31,Math.max(11,oy-5));
    grid.fillText('Y/mm',Math.min(width-31,ox+4),11);

    const state={layer,width,height};
    workspaceLayer=state;
    // Let the arm and the controls paint before drawing the workspace mask.
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      if(workspaceLayer!==state) return;
      drawWorkspaceMask(grid,width,height,screen);
      drawForbidden(grid,screen);
      draw();
    }));
  }
  function drawForbidden(grid,screen) {
    for(const [left,right,bottom,top] of config.forbidden) {
      const [x,y]=screen([left,top]);
      const [endX,endY]=screen([right,bottom]);
      grid.fillStyle='#e06f5b55';grid.fillRect(x,y,endX-x,endY-y);
    }
  }
  function drawWorkspaceMask(grid,width,height,screen) {
    const ratio=Math.min(1,720/Math.max(width,height));
    const mask=document.createElement('canvas');
    mask.width=Math.max(1,Math.round(width*ratio));
    mask.height=Math.max(1,Math.round(height*ratio));
    const maskWidth=mask.width,maskHeight=mask.height;
    const maskContext=mask.getContext('2d');
    const pixels=maskContext.createImageData(maskWidth,maskHeight);
    const coverage=new Uint8Array(maskWidth*maskHeight);
    const rows=workspace.rows.map(row=>row.map(point=>{
      const [x,y]=screen(point);
      return [x*maskWidth/width,y*maskHeight/height];
    }));
    // Merge the mesh into scanlines. Overlapping cells set the same mask bit,
    // so folds do not darken the fill or burden Canvas with a huge path.
    function triangle(a,b,c) {
      const first=Math.max(0,Math.ceil(Math.min(a[1],b[1],c[1])-.5));
      const last=Math.min(maskHeight-1,Math.floor(Math.max(a[1],b[1],c[1])-.5));
      for(let row=first;row<=last;row++) {
        const y=row+.5;
        let left=Infinity,right=-Infinity;
        function intersect(p,q) {
          if(y<Math.min(p[1],q[1]) || y>=Math.max(p[1],q[1])) return;
          const x=p[0]+(q[0]-p[0])*(y-p[1])/(q[1]-p[1]);
          left=Math.min(left,x);right=Math.max(right,x);
        }
        intersect(a,b);intersect(b,c);intersect(c,a);
        const start=Math.max(0,Math.ceil(left-.5));
        const end=Math.min(maskWidth,Math.floor(right-.5)+1);
        if(start<end) coverage.fill(1,row*maskWidth+start,row*maskWidth+end);
      }
    }
    for(let i=1;i<rows.length;i++) {
      for(let j=1;j<rows[i].length;j++) {
        const a=rows[i-1][j-1],b=rows[i-1][j],c=rows[i][j-1],d=rows[i][j];
        triangle(a,b,c);triangle(b,d,c);
      }
    }
    for(let i=0;i<coverage.length;i++) {
      if(!coverage[i]) continue;
      const offset=i*4;
      pixels.data[offset]=157;pixels.data[offset+1]=221;pixels.data[offset+2]=135;pixels.data[offset+3]=56;
    }
    maskContext.putImageData(pixels,0,0);
    grid.drawImage(mask,0,0,width,height);
  }
  function draw() {
    const width=plane.clientWidth, height=plane.clientHeight;
    if(!width||!height) return;
    const dpr=window.devicePixelRatio||1;
    const w=Math.round(width*dpr),h=Math.round(height*dpr);
    if(plane.width!==w || plane.height!==h) { plane.width=w; plane.height=h; }
    ctx.setTransform(w/width,0,0,h/height,0,0);
    ctx.clearRect(0,0,width,height);
    const rendered=modeledPose??pose;
    const offset=40/Math.SQRT2;
    const [sx,sy]=rendered.joint;
    const side=[sx-offset,sy+offset], root=[-offset,offset];
    const {minX,minY,maxX,maxY}=workspace.bounds;
    const top=Math.max(maxY,config.upper+offset), left=minX-offset;
    const pad=Math.max(11,Math.min(width,height)*.024);
    let scaleX=Math.max(.01,(width-pad*2)/(maxX-left));
    let scaleY=Math.max(.01,(height-pad*2)/(top-minY));
    // The compact plot fills the height without widening the dashboard panel.
    // Expanded view keeps equal lengths per millimeter on the two axes.
    if(panel.classList.contains('expanded')) scaleX=scaleY=Math.min(scaleX,scaleY);
    const ox=(width-(maxX+left)*scaleX)/2, oy=(height+(top+minY)*scaleY)/2;
    transform={ox,oy,scaleX,scaleY};
    const screen=([x,y])=>[ox+x*scaleX,oy-y*scaleY];
    if(workspaceLayer?.width!==width || workspaceLayer.height!==height ||
       workspaceLayer.layer.width!==w || workspaceLayer.layer.height!==h) {
      paintWorkspace(width,height,w,h,screen,scaleX,scaleY);
    }
    ctx.drawImage(workspaceLayer.layer,0,0,width,height);
    const weight=Math.max(2.5,Math.min(scaleX,scaleY)*5);
    ctx.lineCap='round';ctx.lineJoin='round';
    function bar(color,...path) {
      ctx.beginPath();
      path.forEach((p,i)=>i?ctx.lineTo(...screen(p)):ctx.moveTo(...screen(p)));
      ctx.strokeStyle=color;ctx.lineWidth=weight;ctx.stroke();
    }
    function disc([x,y],r,fill,stroke,lineWidth) {
      ctx.beginPath();ctx.arc(x,y,r,0,2*Math.PI);
      if(fill){ctx.fillStyle=fill;ctx.fill();}
      if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=lineWidth;ctx.stroke();}
    }
    const origin=[0,0],tcp=[rendered.x,rendered.y];
    bar(blue,origin,root,side,rendered.joint,origin);
    bar(green,rendered.joint,rendered.wrist,rendered.outerWrist);
    if(rendered.foreRoot) bar(green,rendered.joint,rendered.foreRoot,rendered.outerWrist);
    bar(orange,rendered.outerWrist,tcp);
    const pins=[origin,root,side,rendered.joint,rendered.wrist,rendered.outerWrist,rendered.foreRoot];
    for(const pin of pins) if(pin) disc(screen(pin),weight*.86,background,gold,Math.max(1.3,weight*.35));

    const r=Math.max(5.4,weight*1.1);
    const marker=screen([goal.x,goal.y]);
    const estimate=screen(tcp);
    disc(marker,r,invalid?'#ff5341':orange,background,1.2);
    disc(estimate,r+2.9,null,gold,Math.max(1.6,weight*.34));
  }
  function release() {
    if(dragFrame) cancelAnimationFrame(dragFrame);
    dragFrame=0;dragTarget=null;
    const pointer=drag?.id;
    drag=null;
    if(pointer!==undefined && plane.hasPointerCapture(pointer)) plane.releasePointerCapture(pointer);
    plane.style.cursor='default';
  }
  function stop(message,warning=false) {
    if(link?.supportsSlew && armReady) link.holdSlew(config.channels);
    document.dispatchEvent(new Event('vehicle-reset-arm-jog'));
    if(animationFrame!==null) cancelAnimationFrame(animationFrame);
    if(modeledPose && link?.supportsSlew) pose=modeledPose;
    animationFrame=null;frameTime=null;modeledPose=null;
    motion=new ServoMotion.Motion(pose.pulses);
    generation++;pending=null;release();invalid=warning;
    if(!warning) {goal={x:pose.x,y:pose.y};writeTarget(goal);syncArmSliders(pose.pulses);}
    tell(message,warning);draw();
  }

  function controls() {
    homeButton.disabled=transition || !!link?.servoDisabled;
    for(const button of mineralButtons) button.disabled=transition || !!link?.servoDisabled;
    id('arm-mode').textContent=armReady?(config.calibrated?'Connected':'Approximate XY active')
      :ready?'Arm PWM ready':transition?'Connecting':'Simulation';
    id('link-arm').textContent=ready?'Disconnect Bluetooth':'Connect Bluetooth';
    id('link-arm').disabled=transition;
    id('settings-arm').disabled=!!link||transition;
    const start=id('start-arm');
    start.hidden=!ready || !needsHome;
    start.disabled=transition || !!link?.servoDisabled;
    start.textContent='Slow Home';
    start.title='Return slowly from the current commanded PWM.';
  }
  async function disconnect(message) {
    const old=link;
    if(!old) return;
    link=null; ready=false;armReady=false;needsHome=false;transition=true;
    VehicleConsole.detach(message);
    stop(message);
    controls();
    try {await old?.close();} finally {transition=false;controls();}
  }
  function scheduleMotion() {
    if(animationFrame===null && !transition) animationFrame=requestAnimationFrame(tick);
  }
  function arrived() {
    frameTime=null;modeledPose=null;
    tell(link?'PWM target estimated; verify actual arm position.':goal.edge?'Workspace edge reached':'Move complete');
  }
  function coordinatedRates(pulses,limits) {
    const rates=limits??VehicleConsole.armRates();
    const distance=pulses.map((pulse,i)=>Math.abs(pulse-motion.axes[i].position));
    const duration=Math.max(...distance.map((value,i)=>value/rates[i]));
    return distance.map((value,i)=>duration && value>=10
      ? Math.min(rates[i],Math.max(10,value/duration)) : rates[i]);
  }
  async function send(next,now) {
    const active=link;
    const command={generation};
    inFlight=command;lastSend=now;
    next.pulses.forEach((value,i)=>{if(value!==pose.pulses[i]) lastChange[i]=now;});
    try {
      await active.pair(config.channels,next.pulses);
      if(active!==link) return;
      pose=next;
      if(command.generation!==generation) {
        motion=new ServoMotion.Motion(next.pulses);
        if(!pending && !invalid) {goal={x:next.x,y:next.y};writeTarget(goal);}
        draw();
      }
    } catch(error) {
      if(active===link && error.name!=='AbortError') await disconnect(error.message+'. Reconnect to read the arm position.');
    } finally {
      if(inFlight===command) inFlight=null;
      if(link===active && armReady && (command.generation===generation || pending)) {
        scheduleMotion();
      }
    }
  }
  function tick(now) {
    animationFrame=null;
    if(transition) return;
    try {
      if(pending) {
        if(pending.limits || motion.limits) motion=new ServoMotion.Motion(motion.pulses());
        motion.retarget(pending.pulses,pending.limits);
        if(link?.supportsSlew && armReady && !config.forbidden.length) {
          link.setSlewTargets(config.channels,pending.pulses,coordinatedRates(pending.pulses,pending.limits));
        }
        tell(goal.edge?'Moving to workspace edge':'Moving arm');
        pending=null;
      }
      // Animation time follows the display clock independently of serial ACKs.
      const dt=frameTime===null?0:Math.min(maxFrameSeconds,Math.max(0,(now-frameTime)/1000));
      frameTime=now;
      const modeled=PlanarArm.poseAtPulses(config,motion.advance(dt));
      PlanarArm.checkSegment(config,modeledPose??pose,modeled);
      if(!link) {
        pose=modeled;
        draw();
        if(motion.running) scheduleMotion();else arrived();
        return;
      }
      if(!armReady) return;
      modeledPose=modeled;
      draw();
      if(link.supportsSlew) {
        if(config.forbidden.length && (now-lastSend>=40 || !motion.running)) {
          link.setSlewTargets(config.channels,modeled.pulses,motion.limits??VehicleConsole.armRates());
          lastSend=now;
        }
        pose=modeled;
        if(motion.running) scheduleMotion();else arrived();
        return;
      }
      if(inFlight || now-lastSend<20) {scheduleMotion();return;}
      const pulses=motion.command(pose.pulses,lastChange.map(time=>(now-time)/1000),config.pulseStepLimit);
      const changed=pulses.some((value,i)=>value!==pose.pulses[i]);
      if(changed) {
        const next=PlanarArm.fromPulses(config,pulses);
        PlanarArm.checkSegment(config,pose,next);
        void send(next,now);
        scheduleMotion();
        return;
      }
      const reached=modeled.pulses.every((pulse,i)=>Math.round(pulse/10)*10===pose.pulses[i]);
      if(motion.running || !reached) scheduleMotion();
      else arrived();
    } catch(error) {stop(error.message+'. Motion stopped.',true);}
  }
  function move(x,y,snapToEdge=false) {
    if(transition || settings.open || link?.servoDisabled || !Number.isFinite(x)||!Number.isFinite(y)) return;
    if(link && !armReady) {
      tell('Use HOME or a mineral preset to initialize arm PWM first.',true);
      return;
    }
    let target={x,y},solved;
    try {
      solved=PlanarArm.solve(config,x,y,modeledPose??pose,!link);
    } catch(error) {
      if(!snapToEdge) {
        goal=target;writeTarget(goal);stop(error.message+'. Motion stopped.',true);
        return;
      }
      const edge=PlanarArm.nearestReachable(config,workspace,x,y,pose);
      target={x:edge.x,y:edge.y,edge:true};
      solved=edge;
    }
    if(!invalid && target.x===goal.x && target.y===goal.y && target.edge===goal.edge) return;
    invalid=false;goal=target;writeTarget(goal);
    pending={pulses:solved.pulses};
    syncArmSliders(solved.pulses);
    scheduleMotion();
  }
  function moveAxis(axis,value) {
    if(transition || settings.open || (link && !armReady) || !Number.isFinite(value)) return;
    const start=goal[axis];
    let candidate={x:goal.x,y:goal.y,[axis]:value};
    for(let attempt=0;attempt<12;attempt++) {
      try {
        PlanarArm.solve(config,candidate.x,candidate.y,modeledPose??pose,true);
        move(candidate.x,candidate.y);
        return;
      } catch {
        candidate[axis]=(candidate[axis]+start)/2;
      }
    }
    writeTarget(goal);
  }
  document.addEventListener('vehicle-axis-arm',event=>{
    if(drag) return;
    moveAxis(event.detail.axis,event.detail.value);
  });
  function homePulses() {return PlanarArm.solve(config,...config.positions.Home).pulses;}
  async function prepareArm() {
    if(!link || armReady) return true;
    const active=link;
    if(transition || active.servoDisabled || !active.supportsSlew) return false;
    transition=true;controls();
    try {
      const current=[];
      const refs=[];
      for(const channel of config.channels) {
        const pulse=await active.read(channel);
        current.push(pulse);
        refs.push(pulse || await active.readReference(channel).catch(()=>0));
      }
      if(link!==active) return false;
      if(refs.includes(0)) {
        const reference=homePulses();
        for(let i=0;i<refs.length;i++) if(!refs[i]) refs[i]=reference[i];
        tell('Using the recorded Home starting PWM. Actual position is unknown.');
      }
      const initial=PlanarArm.fromPulses(config,refs);
      for(let i=0;i<refs.length;i++) {
        if(link!==active) return false;
        if(!current[i]) await active.setServo(config.channels[i],refs[i]);
      }
      if(link!==active) return false;
      takeOver(initial);
      return true;
    } catch(error) {
      if(link===active) tell(error.message,true);
      return false;
    } finally {if(link===active){transition=false;controls();}}
  }
  async function moveByPulses(pulses,indices,limits) {
    if(transition || settings.open || link?.servoDisabled) return;
    if(link && armReady && limits) {
      const active=link;
      stop('Synchronizing current PWM for the preset.');
      transition=true;controls();
      try {
        const current=[];
        for(const channel of config.channels) current.push(await active.read(channel));
        if(link!==active) return;
        if(current.includes(0)) {armReady=false;needsHome=true;}
        else takeOver(PlanarArm.fromPulses(config,current));
      } catch(error) {if(link===active) tell(error.message,true);return;}
      finally {if(link===active){transition=false;controls();}}
    }
    if(link && !armReady) {
      if(!await prepareArm()) {syncArmSliders(motion.axes.map(axis=>axis.target));return;}
      if(indices.length===1) {
        const selected=pulses[indices[0]];
        pulses=motion.pulses();pulses[indices[0]]=selected;
      }
    }
    try {
      const target=PlanarArm.poseAtPulses(config,pulses);
      PlanarArm.checkSegment(config,modeledPose??pose,target);
      invalid=false;goal={x:target.x,y:target.y};pending={pulses,limits};
      writeTarget(goal);syncArmSliders(pulses);scheduleMotion();
    } catch(error) {
      syncArmSliders(motion.axes.map(axis=>axis.target));tell(error.message,true);
    }
  }
  function goHome() {
    const pulses=homePulses();
    void moveByPulses(pulses,[0,1],[VehicleModel.homeRate,VehicleModel.homeRate]);
  }
  homeButton.onclick=goHome;
  document.addEventListener('vehicle-input',event=>{
    const {control,value}=event.detail;
    if(control!=='shoulder' && control!=='elbow') return;
    const index=control==='shoulder'?0:1;
    const pulses=[...(pending?.pulses??motion.axes.map(axis=>axis.target))];
    pulses[index]=value;
    moveByPulses(pulses,[index]);
  });
  for(const button of mineralButtons) button.addEventListener('click',()=>{
    if(config.channels[0]!==1 || config.channels[1]!==2) {
      tell('Mineral positions require S1 shoulder and S2 elbow.',true);
      return;
    }
    void moveByPulses(button.dataset.armPwm.split(',').map(Number),[0,1],VehicleConsole.mineralRates());
  });
  document.addEventListener('vehicle-arm-speed',()=>{
    if(motion?.running && !motion.limits) {
      motion.replan();
      pending={pulses:motion.axes.map(axis=>axis.target)};
      scheduleMotion();
    }
  });
  id('arm-target').onsubmit=event=>{event.preventDefault();move(id('arm-x').valueAsNumber,id('arm-y').valueAsNumber);};
  id('go-preset').onclick=()=>{if(preset.value==='Home') goHome();else {const p=config.positions[preset.value];if(p) move(...p);}};
  id('stop-arm').onclick=()=>{
    link?.cancelServoMotion('P');
    stop('Move queue stopped. Holding last PWM.');
  };
  document.addEventListener('vehicle-jog-arm',event=>{
    if(drag) return;
    const [dx,dy]=event.detail;
    move(goal.x+dx,goal.y+dy,true);
  });
  document.addEventListener('vehicle-stop-arm',()=>{
    stop('Move queue stopped. Holding last PWM.');
  });
  document.addEventListener('vehicle-servo-state',controls);
  document.addEventListener('vehicle-direct-arm',()=>{
    armReady=false;
    needsHome=ready;
    stop('Use HOME or a mineral preset to resume from the current PWM.');
    controls();
  });
  window.addEventListener('keydown',event=>{
    if(event.key==='Escape' && !settings.open) id('stop-arm').click();
  });
  window.addEventListener('blur',()=>{
    if(!transition && (pending||motion.running||drag||animationFrame!==null||inFlight)) {
      stop('Move queue stopped when the window lost focus.');
    }
  });
  id('expand-arm').onclick=()=>{
    release();
    const expanded=panel.classList.toggle('expanded');
    const toggle=id('expand-arm');
    const label=expanded?'Collapse arm controls':'Expand arm controls';
    toggle.setAttribute('aria-expanded',expanded);
    toggle.setAttribute('aria-label',label);
    toggle.title=label;
    id('arm-tools').hidden=!expanded;
    workspaceLayer=null;
    draw();
  };
  function where(event) {
    const rect=plane.getBoundingClientRect(),{ox,oy,scaleX,scaleY}=transform;
    return {x:(event.clientX-rect.left-ox)/scaleX,y:(oy-event.clientY+rect.top)/scaleY};
  }
  plane.onpointerdown=event=>{
    if(transition||drag||event.button!==0) return;
    const p=where(event);
    const point=nearest(p);
    if(!point) return;
    drag={id:event.pointerId,dx:p.x-point.x,dy:p.y-point.y};
    plane.setPointerCapture(event.pointerId);plane.style.cursor='grabbing';
  };
  function nearest(p) {
    const {scaleX,scaleY}=transform;
    const distance=q=>Math.hypot((p.x-q.x)*scaleX,(p.y-q.y)*scaleY);
    const shown=modeledPose??pose;
    const point=distance(goal)<distance(shown)?goal:shown;
    return distance(point)<=24?point:null;
  }
  plane.onpointermove=event=>{
    const p=where(event);
    if(!drag) {plane.style.cursor=nearest(p)?'grab':'default';return;}
    if(drag.id!==event.pointerId) return;
    dragTarget=[p.x-drag.dx,p.y-drag.dy];
    if(!dragFrame) dragFrame=requestAnimationFrame(()=>{
      dragFrame=0;
      if(dragTarget && drag) move(...dragTarget,true);
      dragTarget=null;
    });
  };
  plane.onpointerup=event=>{
    if(drag?.id!==event.pointerId) return;
    if(dragTarget) move(...dragTarget,true);
    release();
  };
  plane.onpointercancel=plane.onlostpointercapture=event=>{
    if(drag?.id===event.pointerId) stop('Drag canceled. Motion stopped.');
  };
  id('settings-arm').onclick=()=>{
    stop('Motion stopped. Edit calibration.');id('arm-config').value=JSON.stringify(config,null,2);
    id('config-error').textContent=''; settings.showModal();
  };
  id('cancel-arm').onclick=()=>settings.close();
  id('apply-arm').onclick=()=>{
    try {
      const c=validate(JSON.parse(id('arm-config').value));
      localStorage.setItem(key,JSON.stringify(c));reset(c);settings.close();tell('Calibration saved. Simulation reset to Home.');
    }catch(error){id('config-error').textContent=error.message;}
  };
  function takeOver(initial) {
    pose=initial;motion=new ServoMotion.Motion(pose.pulses);
    lastSend=-Infinity;lastChange=[-Infinity,-Infinity];
    goal={x:pose.x,y:pose.y};writeTarget(goal);syncArmSliders(pose.pulses);draw();
    armReady=true;needsHome=false;
    const message=config.calibrated?'Servo PWM read. Drag the gripper target.'
      :'Approximate XY active. Drag the gripper target.';
    tell(message);
    if(!config.calibrated) VehicleConsole.report(message);
  }
  id('start-arm').onclick=goHome;
  id('link-arm').onclick=async()=>{
    if(transition) return;
    if(link){await disconnect('Disconnected. Commands stopped.');return;}
    try {VehicleConsole.checkChannels(config.channels);}
    catch(error){tell(error.message,true);VehicleConsole.report(error.message,true);return;}
    stop('Select a Bluetooth serial port.');transition=true;controls();
    const active=new ArmBluetooth(message=>{if(link===active) void disconnect(message || 'Bluetooth connection lost.');});
    link=active;
    try {
      await active.open();
      const all=[];
      for(let channel=1;channel<=5;channel++) all.push(await active.read(channel));
      const pulses=config.channels.map(channel=>all[channel-1]);
      const baseChannel=VehicleConsole.baseChannel();
      const baseReference=all[baseChannel-1] || await active.readReference(baseChannel).catch(()=>0);
      if(link!==active) return;
      ready=true;transition=false;
      VehicleConsole.attach(active,all,config.channels,config.calibrated?[]:PlanarArm.recordedHomePWM,baseReference);
      if(pulses.includes(0)) {
        armReady=false;needsHome=true;
        tell('Select HOME or a mineral preset. Inactive channels use the last known PWM or the Home reference.');
      } else {
        try {takeOver(PlanarArm.fromPulses(config,pulses));}
        catch(error) {needsHome=true;tell('Servo PWM exceeds the calibrated range. '+error.message,true);}
      }
      controls();
    }catch(error){if(link===active) await disconnect(error.message);}
  };
  window.addEventListener('pagehide',()=>{stop('Page closed.');if(link)void disconnect('Page closed.');});
  document.addEventListener('visibilitychange',()=>{if(document.hidden) stop('Page hidden. Holding last PWM.');});
  try {
    const saved=JSON.parse(localStorage.getItem(key) ?? localStorage.getItem('rm-planar-v24'));
    reset(validate(saved||PlanarArm.sample));tell('Drag the orange target.');
  }
  catch(error) {reset(validate(PlanarArm.sample));tell('Sample calibration loaded. '+error.message);}
  new ResizeObserver(draw).observe(plane);controls();
})();
