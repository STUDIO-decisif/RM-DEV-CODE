'use strict';
// Angles are measured from +X, elbow relative to the upper arm. Lengths in mm.
const PlanarArm = (() => {
  const rad = Math.PI / 180;
  const recordedHomePWM = Object.freeze([1880,1320]);
  const sample = {
    // The upper 40 mm connector closes the parallel linkage.
    // Follow the 200 mm and 120 mm reference bars to the inner wrist pin.
    calibrated: false, upper: 200, fore: 120, wristLink: 40, tool: [40, 0], toolFrame: 'fourbar',
    channels: [1, 2], elbowCoupling: 0,
    // Measured neutral pose, with illustrative slopes and relative-elbow
    // coupling for the offline preview. Confirm these on the real arm.
    shoulderMap: [[7.2,500], [90,recordedHomePWM[0]], [127.2,2500]],
    elbowMap: [[-139.2,2500], [-90,recordedHomePWM[1]], [-19.2,500]],
    speed: 25, pulseStepLimit: 30, forbidden: [],
    positions: { Home: [200, 200], Approach: [235, 180], Grip: [235, 130], Lift: [235, 205], Stow: null }
  };
  function check(ok, message) { if (!ok) throw Error(message); }
  const pair = a => Array.isArray(a) && a.length === 2 && a.every(Number.isFinite);
  const inside = (n, range) => n >= range[0]-1e-8 && n <= range[1]+1e-8;
  const interval = a => pair(a) && a[0] < a[1];
  const wrap = angle => ((angle+180)%360+360)%360-180;
  const pwmRange = map => [map[0][1],map.at(-1)[1]].sort((a,b)=>a-b);
  // Older saved profiles measured tool displacement directly from their chosen wrist pin.
  const connectorLength = ({wristLink = 0}) => wristLink;
  const toolOffset = c => [connectorLength(c) + c.tool[0], c.tool[1]];
  function configure(c) {
    check(c && typeof c.calibrated === 'boolean', 'calibrated must be true or false.');
    check([c.upper,c.fore].every(n => Number.isFinite(n) && n > 0 && n <= 2000), 'Arm lengths must be greater than 0 and at most 2000 mm.');
    check(pair(c.tool) && ['horizontal','forearm','fourbar'].includes(c.toolFrame), 'Check tool offset and orientation.');
    check(Number.isFinite(connectorLength(c)) && connectorLength(c)>=0, 'Check the wrist link length.');
    if(c.toolFrame==='fourbar') {
      check(connectorLength(c)>0 && connectorLength(c)<c.fore, 'Fourbar mode requires a positive wrist link shorter than the forearm.');
    }
    check(pair(c.channels) && c.channels.every(n=>Number.isInteger(n)&&inside(n,[1,5])) && c.channels[0]!==c.channels[1], 'Choose two different servo channels from 1 to 5.');
    check(Number.isFinite(c.elbowCoupling), 'Check the elbow coupling.');
    for (const map of [c.shoulderMap,c.elbowMap]) {
      check(Array.isArray(map) && map.length>=2 && map.every(pair), 'Provide at least two [angle, PWM] pairs per axis.');
      const sign = Math.sign(map.at(-1)[1]-map[0][1]);
      map.forEach(([a,u],i)=>{
        check(inside(u,[500,2500]) && u%10===0, 'Calibration PWM must use 10 µs steps between 500 and 2500 µs.');
        check(!i || (a>map[i-1][0] && sign*(u-map[i-1][1])>0), 'Use ascending angles and strictly ascending or descending PWM values.');
      });
    }
    check(Number.isFinite(c.speed) && inside(c.speed,[1,150]) && Number.isInteger(c.pulseStepLimit) && inside(c.pulseStepLimit,[10,200]), 'Check move speed and per-step PWM limit.');
    check(Array.isArray(c.forbidden) && c.forbidden.every(r=>Array.isArray(r)&&r.length===4&&interval(r.slice(0,2))&&interval(r.slice(2))), 'Use [xmin, xmax, ymin, ymax] for forbidden regions.');
    check(c.positions && typeof c.positions==='object' && !Array.isArray(c.positions) && pair(c.positions.Home) && Object.values(c.positions).every(p=>p===null||pair(p)), 'Each preset must be [X, Y] or null. Home is required.');
    const [dx,dy]=toolOffset(c);
    check(c.toolFrame!=='forearm' || Math.hypot(c.fore+dx,dy)>0, 'The effective tool arm has zero length.');
    return c;
  }
  function interpolate(table, value, inverse=false) {
    const k = inverse ? 1 : 0, v = 1-k;
    for(let i=1;i<table.length;i++) {
      const a=table[i-1], b=table[i];
      const t=(value-a[k])/(b[k]-a[k]);
      if(t>=-1e-9 && t<=1+1e-9) return a[v]+t*(b[v]-a[v]);
    }
    throw Error('Outside the servo calibration range.');
  }
  function forward(c,s,e) {
    const forearm=wrap(s+e), a=s*rad, b=forearm*rad;
    const joint=[c.upper*Math.cos(a),c.upper*Math.sin(a)];
    const wrist=[joint[0]+c.fore*Math.cos(b),joint[1]+c.fore*Math.sin(b)];
    const fourbar=c.toolFrame==='fourbar';
    const connector=connectorLength(c);
    const crossed=fourbar && forearm<0;
    // The other circle intersection is the reflection across the line
    // joining the two circle centers. The wrist turns by twice its angle.
    const t=crossed
      ? 2*Math.atan2(c.fore*Math.sin(b),c.fore*Math.cos(b)-connector)
      : c.toolFrame==='forearm'?b:0;
    const [dx,dy]=toolOffset(c);
    const outerWrist=[wrist[0]+connector*Math.cos(t),wrist[1]+connector*Math.sin(t)];
    const x=wrist[0]+dx*Math.cos(t)-dy*Math.sin(t), y=wrist[1]+dx*Math.sin(t)+dy*Math.cos(t);
    const foreRoot=fourbar?[joint[0]+connector,joint[1]]:null;
    return {x,y,s,e,joint,wrist,outerWrist,foreRoot,forearm,crossed};
  }
  function fromPulses(c,pulses) {
    check(pair(pulses) && pulses.every(p=>p%10===0), 'PWM must use 10 µs steps.');
    return poseAtPulses(c,pulses);
  }
  function poseAtPulses(c,pulses) {
    const s=interpolate(c.shoulderMap,pulses[0],true);
    const e=interpolate(c.elbowMap,pulses[1],true)-c.elbowCoupling*s;
    return {...forward(c,s,e),pulses};
  }
  function interpolatePose(c,from,to,t) {
    if(t<=0) return from;
    if(t>=1) return to;
    return poseAtPulses(c,from.pulses.map((p,i)=>p+(to.pulses[i]-p)*t));
  }
  function triangleCandidates(c,x,y) {
    const fixed=c.toolFrame!=='forearm';
    const [dx,dy]=toolOffset(c);
    const u=fixed?x-dx:x, v=fixed?y-dy:y;
    const length=fixed?c.fore:Math.hypot(c.fore+dx,dy);
    const offset=fixed?0:Math.atan2(dy,c.fore+dx);
    const cosine=(u*u+v*v-c.upper*c.upper-length*length)/(2*c.upper*length);
    if(Math.abs(cosine)>1+1e-10) return [];
    const bend=Math.acos(Math.max(-1,Math.min(1,cosine)));
    const candidates=[];
    for(const angle of [bend,-bend]) {
      const e=(angle-offset)/rad;
      const s=(Math.atan2(v,u)-Math.atan2(length*Math.sin(angle),c.upper+length*Math.cos(angle)))/rad;
      if(c.toolFrame==='fourbar' && Math.sin((s+e)*rad)<-1e-9) continue;
      candidates.push({s,e});
    }
    return candidates;
  }
  // Derivative roots split the interval into monotone sections. Include roots
  // at their boundaries so targets on the edge of reach are also considered.
  function polynomialRoots(coefficients,low,high) {
    const scale=Math.max(...coefficients.map(Math.abs));
    if(!scale) return [low,high];
    const c=coefficients.map(value=>value/scale);
    while(c.length>1 && Math.abs(c.at(-1))<1e-13) c.pop();
    if(c.length===1) return [];
    const derivative=c.slice(1).map((value,i)=>value*(i+1));
    const cuts=[low,...polynomialRoots(derivative,low,high).filter(t=>t>low&&t<high),high];
    const value=t=>c.reduceRight((sum,k)=>sum*t+k,0);
    const roots=cuts.filter(t=>Math.abs(value(t))<1e-11);
    for(let i=1;i<cuts.length;i++) {
      let left=cuts[i-1],right=cuts[i];
      const sign=Math.sign(value(left));
      if(Math.sign(value(right))*sign>=0) continue;
      for(let step=0;step<42;step++) {
        const mid=(left+right)/2;
        if(value(mid)*sign>0) left=mid;
        else right=mid;
      }
      roots.push((left+right)/2);
    }
    return roots;
  }
  function crossedCandidates(c,x,y) {
    const length=c.fore, short=connectorLength(c);
    const [dx,dy]=toolOffset(c);
    // |target - local TCP|² = upper². Multiply by the wrist-rotation
    // denominator, then substitute t=tan((forearm+90°)/2).
    // The entire lower half-plane maps to [-1,1], away from tangent poles.
    const ax=-short*x-length**2+short*dx, ay=short*(dy-y);
    const bx=length*(x-dx+short), by=length*(y-dy);
    const cx=length*(y+dy), cy=-length*(x+dx-short);
    const numeratorX=[ax-cx,2*bx,ax+cx], numeratorY=[ay-cy,2*by,ay+cy];
    const magnitude=length**2+short**2, shoulderSquared=c.upper**2;
    const denominator=[magnitude,-4*length*short,2*magnitude,-4*length*short,magnitude];
    const polynomial=denominator.map(k=>-shoulderSquared*k);
    for(let i=0;i<3;i++) {
      for(let j=0;j<3;j++) {
        polynomial[i+j]+=numeratorX[i]*numeratorX[j]+numeratorY[i]*numeratorY[j];
      }
    }
    return polynomialRoots(polynomial,-1,1).map(t=>{
      const b=-Math.PI/2+2*Math.atan(t);
      const wx=length*Math.cos(b),wy=length*Math.sin(b);
      const wristAngle=2*Math.atan2(wy,wx-short);
      const jointX=x-wx-dx*Math.cos(wristAngle)+dy*Math.sin(wristAngle);
      const jointY=y-wy-dx*Math.sin(wristAngle)-dy*Math.cos(wristAngle);
      const s=Math.atan2(jointY,jointX)/rad;
      return {s,e:b/rad-s};
    });
  }
  function angleCopies(angle,map) {
    const min=map[0][0],max=map.at(-1)[0];
    const copies=[];
    for(let turn=Math.ceil((min-angle-1e-8)/360);turn<=Math.floor((max-angle+1e-8)/360);turn++) {
      copies.push(angle+360*turn);
    }
    return copies;
  }
  function solve(c,x,y,near,preview=false) {
    check(Number.isFinite(x)&&Number.isFinite(y),'Enter valid XY coordinates.');
    const shapes=triangleCandidates(c,x,y);
    if(c.toolFrame==='fourbar') shapes.push(...crossedCandidates(c,x,y));
    const candidates=[];
    for(const shape of shapes) {
      for(const s of angleCopies(shape.s,c.shoulderMap)) {
        for(const drive of angleCopies(shape.e+c.elbowCoupling*s,c.elbowMap)) {
          const raw=[interpolate(c.shoulderMap,s),interpolate(c.elbowMap,drive)];
          candidates.push(preview?poseAtPulses(c,raw):fromPulses(c,raw.map(p=>10*Math.round(p/10))));
        }
      }
    }
    check(candidates.length,'No solution within the calibrated PWM limits.');
    const error=p=>Math.hypot(p.x-x,p.y-y);
    const travel=p=>Math.hypot(p.pulses[0]-near.pulses[0],p.pulses[1]-near.pulses[1]);
    candidates.sort(near?(a,b)=>travel(a)-travel(b)||error(a)-error(b):(a,b)=>error(a)-error(b));
    return candidates[0];
  }
  function workspace(c,step=10) {
    const pulses=[c.shoulderMap,c.elbowMap].map(map=>{
      const [min,max]=pwmRange(map);
      const samples=Array.from({length:Math.floor((max-min)/step)+1},(_,i)=>min+step*i);
      if(samples.at(-1)!==max) samples.push(max);
      return samples;
    });
    const axes=pulses.map((samples,i)=>
      samples.map(pulse=>interpolate(i===0?c.shoulderMap:c.elbowMap,pulse,true)));
    const bounds={minX:0,maxX:0,minY:0,maxY:0};
    const rows=axes[0].map(s=>axes[1].map(drive=>{
      const p=forward(c,s,drive-c.elbowCoupling*s);
      for(const [x,y] of [p.joint,p.wrist,p.outerWrist,[p.x,p.y]]) {
        bounds.minX=Math.min(bounds.minX,x);
        bounds.maxX=Math.max(bounds.maxX,x);
        bounds.minY=Math.min(bounds.minY,y);
        bounds.maxY=Math.max(bounds.maxY,y);
      }
      return [p.x,p.y];
    }));
    return {rows,bounds,pulses,step};
  }
  function nearestReachable(c,space,x,y,near) {
    const {rows,pulses,step}=space;
    let best, minDistance=Infinity, minTravel=Infinity;
    function consider(px,py,shoulder,elbow) {
      const distance=(px-x)**2+(py-y)**2;
      if(distance>minDistance+1e-8) return;
      const travel=near?(shoulder-near.pulses[0])**2+(elbow-near.pulses[1])**2:0;
      if(distance<minDistance-1e-8 || travel<minTravel) {
        minDistance=distance;
        minTravel=travel;
        best=[shoulder,elbow];
      }
    }
    for(let i=0;i<rows.length;i++) {
      for(let j=0;j<rows[i].length;j++) {
        const [px,py]=rows[i][j];
        consider(px,py,pulses[0][i],pulses[1][j]);
      }
    }
    // Refine the display-grid match to the actual 10 µs command resolution.
    const [s0,e0]=best;
    const [sMin,sMax]=pwmRange(c.shoulderMap),[eMin,eMax]=pwmRange(c.elbowMap);
    for(let s=Math.max(sMin,s0-step);s<=Math.min(sMax,s0+step);s+=10) {
      for(let e=Math.max(eMin,e0-step);e<=Math.min(eMax,e0+step);e+=10) {
        const pose=fromPulses(c,[s,e]);
        consider(pose.x,pose.y,s,e);
      }
    }
    return fromPulses(c,best);
  }
  // Slab intersection detects even a narrow TCP exclusion zone between samples.
  function checkSegment(c,a,b) {
    for(const [l,r,bot,top] of c.forbidden) {
      let enter=0, exit=1;
      for(const [start,end,lo,hi] of [[a.x,b.x,l,r],[a.y,b.y,bot,top]]) {
        const d=end-start;
        if(d===0) { if(start<lo||start>hi) {exit=-1; break;} continue; }
        const p=(lo-start)/d, q=(hi-start)/d;
        enter=Math.max(enter,Math.min(p,q)); exit=Math.min(exit,Math.max(p,q));
      }
      check(enter>exit,'The path crosses a forbidden region.');
    }
  }
  function planLine(c,start,x,y,preview) {
    checkSegment(c,start,{x,y});
    const length=Math.hypot(x-start.x,y-start.y);
    let count=Math.max(1,Math.ceil(length/(preview?4:Math.min(2,c.speed*0.06))));
    while(count<=8192) {
      const steps=[];
      let previous=start;
      for(let i=1;i<=count;i++) {
        const pose=solve(c,start.x+(x-start.x)*i/count,start.y+(y-start.y)*i/count,previous,preview);
        if(!preview && pose.pulses.some((p,k)=>Math.abs(p-previous.pulses[k])>c.pulseStepLimit)) break;
        checkSegment(c,previous,pose);
        steps.push(pose); previous=pose;
      }
      if(steps.length===count) return {steps,delay:Math.max(60,1000*length/count/c.speed),via:'xy'};
      count*=2;
    }
    throw Error('The path exceeds the PWM step limit or is too long.');
  }
  function plan(c,start,x,y,preview=false) {
    const target=solve(c,x,y,start,preview);
    try {
      return planLine(c,start,x,y,preview);
    } catch {
      const change=target.pulses.map((pulse,i)=>pulse-start.pulses[i]);
      const limit=10*Math.floor(c.pulseStepLimit/10);
      const count=Math.max(1,Math.ceil(Math.max(...change.map(Math.abs))/limit));
      const steps=[];
      let previous=start,delay=60;
      for(let i=1;i<=count;i++) {
        const pulses=change.map((delta,j)=>start.pulses[j]+delta*i/count);
        const pose=preview?poseAtPulses(c,pulses):fromPulses(c,pulses.map(p=>10*Math.round(p/10)));
        checkSegment(c,previous,pose);
        delay=Math.max(delay,1000*Math.hypot(pose.x-previous.x,pose.y-previous.y)/c.speed);
        steps.push(pose);
        previous=pose;
      }
      return {steps,delay,via:'pwm'};
    }
  }
  return {sample,recordedHomePWM,configure,fromPulses,poseAtPulses,interpolatePose,solve,plan,workspace,nearestReachable,checkSegment};
})();
if(typeof module!=='undefined') module.exports=PlanarArm;
