'use strict';

const ServoMotion = (() => {
  const rates=[1800,1800];
  const accelerations=[5400,5400];
  const quantum=10;

  // Build a rest-to-target trapezoid, starting from the current speed.
  // If a new target is behind the braking distance, brake before reversing.
  function profile(position,velocity,target,rate,acceleration) {
    const segments=[];
    let time=0;
    function append(a,duration) {
      if(duration<=1e-10) return;
      segments.push({time,end:time+duration,position,velocity,a});
      position+=velocity*duration+a*duration*duration/2;
      velocity+=a*duration;
      time+=duration;
    }
    let remaining=target-position;
    let direction=Math.sign(remaining);
    if(velocity && (direction*velocity<=0 || velocity*velocity/(2*acceleration)>Math.abs(remaining))) {
      append(-Math.sign(velocity)*acceleration,Math.abs(velocity)/acceleration);
      remaining=target-position;
      direction=Math.sign(remaining);
    }
    if(Math.abs(remaining)<1e-8) return segments;
    // Synchronizing a running axis can require a lower cruise speed. Slow
    // down continuously before applying that new ceiling.
    if(direction*velocity>rate) {
      append(-direction*acceleration,(direction*velocity-rate)/acceleration);
      remaining=target-position;
    }
    const initial=Math.max(0,direction*velocity);
    const peak=Math.max(initial,Math.min(rate,Math.sqrt(acceleration*Math.abs(remaining)+initial*initial/2)));
    const cruise=Math.max(0,Math.abs(remaining)-(2*peak*peak-initial*initial)/(2*acceleration));
    append(direction*acceleration,(peak-initial)/acceleration);
    append(0,cruise/peak);
    append(-direction*acceleration,peak/acceleration);
    return segments;
  }

  const duration=segments=>segments.at(-1)?.end??0;
  function coordinatedProfiles(axes,pulses,limits=rates) {
    const rates=limits;
    const accelerations=limits.map(rate=>rate*3);
    const changes=axes.map((axis,i)=>pulses[i]-axis.position);
    if(axes.every(axis=>Math.abs(axis.velocity)<1e-8)) {
      // A fixed move from rest uses one progress curve for both servos.
      const moving=changes.map((change,i)=>Math.abs(change)>1e-8?i:-1).filter(i=>i>=0);
      if(!moving.length) return axes.map(()=>[]);
      const rate=Math.min(...moving.map(i=>rates[i]/Math.abs(changes[i])));
      const acceleration=Math.min(...moving.map(i=>accelerations[i]/Math.abs(changes[i])));
      const progress=profile(0,0,1,rate,acceleration);
      return axes.map((axis,i)=>moving.includes(i)?progress.map(segment=>({
        ...segment,
        position:axis.position+changes[i]*segment.position,
        velocity:changes[i]*segment.velocity,
        a:changes[i]*segment.a
      })):[]);
    }

    // During a retarget keep each axis's current speed, then slow the
    // shorter remaining move until it finishes with the longer one.
    const build=(i,rate)=>profile(axes[i].position,axes[i].velocity,pulses[i],rate,accelerations[i]);
    const fastest=axes.map((_,i)=>build(i,rates[i]));
    const together=Math.max(...fastest.map(duration));
    return fastest.map((segments,i)=>{
      if(!segments.length || together-duration(segments)<=1e-5) return segments;
      let low=0,high=rates[i];
      let best=segments;
      for(let n=0;n<28;n++) {
        const rate=(low+high)/2;
        const candidate=build(i,rate);
        if(duration(candidate)>together) low=rate;
        else {high=rate;best=candidate;}
      }
      return best;
    });
  }

  class Motion {
    constructor(pulses) {
      this.axes=pulses.map(target=>({position:target,velocity:0,target,time:0,segments:[]}));
    }
    retarget(pulses,limits) {
      const changed=JSON.stringify(this.limits)!==JSON.stringify(limits);
      this.limits=limits;
      if(!changed && this.axes.every((axis,i)=>Math.abs(axis.target-pulses[i])<1e-8)) return;
      const profiles=coordinatedProfiles(this.axes,pulses,this.limits);
      this.axes.forEach((axis,i)=>{
        axis.target=pulses[i];
        axis.segments=profiles[i];
        axis.time=0;
      });
    }
    replan() {
      const pulses=this.axes.map(axis=>axis.target);
      const profiles=coordinatedProfiles(this.axes,pulses,this.limits);
      this.axes.forEach((axis,i)=>{axis.segments=profiles[i];axis.time=0;});
    }
    advance(dt) {
      for(const axis of this.axes) {
        axis.time+=dt;
        const segment=axis.segments.find(p=>axis.time<p.end);
        if(!segment) {
          axis.position=axis.target;axis.velocity=0;axis.segments=[];
          continue;
        }
        const time=axis.time-segment.time;
        axis.position=segment.position+segment.velocity*time+segment.a*time*time/2;
        axis.velocity=segment.velocity+segment.a*time;
      }
      return this.pulses();
    }
    get running() {return this.axes.some(axis=>axis.segments.length);}
    pulses() {return this.axes.map(axis=>axis.position);}
    command(pulses,elapsed,stepLimit) {
      return this.axes.map((axis,i)=>{
        const desired=quantum*Math.round(axis.position/quantum);
        const change=desired-pulses[i];
        // A delayed acknowledgment cannot release a burst of old setpoints.
        const burst=Math.max(quantum,Math.floor((this.limits??rates)[i]*.10/quantum)*quantum);
        const budget=Math.floor((elapsed[i]*(this.limits??rates)[i]+1e-8)/quantum)*quantum;
        const cap=Math.min(budget,burst,Math.floor(stepLimit/quantum)*quantum);
        return pulses[i]+Math.sign(change)*Math.min(Math.abs(change),cap);
      });
    }
  }

  class AuxiliaryMotion {
    constructor(pulse, settings) {
      this.settings = settings;
      this.reset(pulse);
    }
    reset(pulse) {
      this.position = this.target = pulse;
      this.velocity = this.time = 0;
      this.segments = [];
    }
    retarget(target) {
      if (target === this.target) return;
      this.target = target;
      this.replan();
    }
    replan() {
      this.time = 0;
      this.segments = profile(this.position, this.velocity, this.target, this.settings.rate, this.settings.acceleration);
    }
    advance(dt) {
      this.time += dt;
      const segment = this.segments.find(entry => this.time < entry.end);
      if (!segment) {
        this.reset(this.target);
      } else {
        const t = this.time - segment.time;
        this.position = segment.position + segment.velocity * t + segment.a * t * t / 2;
        this.velocity = segment.velocity + segment.a * t;
        if (this.position < this.settings.min || this.position > this.settings.max) {
          this.position = Math.max(this.settings.min, Math.min(this.settings.max, this.position));
          this.velocity = 0;
          this.segments = profile(this.position, 0, this.target, this.settings.rate, this.settings.acceleration);
          this.time = 0;
        }
      }
      return quantum * Math.round(this.position / quantum);
    }
  }

  function setArmRates(values) {
    values.forEach((rate,i)=>{rates[i]=rate;accelerations[i]=rate*3;});
  }
  return {Motion, AuxiliaryMotion,setArmRates};
})();
if(typeof module!=='undefined') module.exports=ServoMotion;
