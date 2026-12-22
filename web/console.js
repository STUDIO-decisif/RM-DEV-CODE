'use strict';

(() => {
  const byId = id => document.getElementById(id);
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const wrap = angle => ((angle % 360) + 360) % 360;
  const signedAngle = angle => wrap(angle + 180) - 180;
  const signal = (control,value,urgent=false) =>
    document.dispatchEvent(new CustomEvent('vehicle-input',{detail:{control,value,urgent}}));

  const fullscreen = byId('fullscreen');
  fullscreen.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
      byId('console-setting').hidePopover();
    } catch {
      fullscreen.textContent = 'Use F11';
    }
  });
  document.addEventListener('fullscreenchange', () => {
    fullscreen.textContent = document.fullscreenElement ? 'Exit Full Screen' : 'Full Screen';
  });

  function setupDial(dial) {
    const face = dial.querySelector('.turn-marks');
    const glyphs = face.parentNode;
    function showScale() {
      const active = dial.matches('.adjusted,:hover,:focus-visible,.is-dragging');
      glyphs.style.opacity = active ? '1' : '0';
    }
    const readout = dial.querySelector('.angle-now');
    const marks = [];
    for (let degrees = 0; degrees < 181; degrees += 30) {
      const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      label.setAttribute('class', 'turn-angle');
      label.setAttribute('x', 516);
      label.setAttribute('y', 280);
      label.setAttribute('dy', '.345em');
      label.setAttribute('transform', 'rotate(' + (-degrees) + ' 280 280)');
      label.textContent = String(degrees);
      face.append(label);
      marks.push({ degrees, label });
    }
    let angle = Number(dial.dataset.value);
    let previousAngle = null;
    let pointer = null;
    let frame = 0;

    function paintDial() {
      frame = 0;
      const value = Math.round(angle);
      const unit = '°';
      if (dial.getAttribute('aria-valuetext') !== value + unit) {
        dial.dataset.value = String(value);
        readout.textContent = value;
        dial.setAttribute('aria-valuenow', value);
        dial.setAttribute('aria-valuetext', value + unit);
      }
      face.setAttribute('transform', 'rotate(' + angle + ' 280 280)');
      for (const mark of marks) {
        // Leave room for the exact, fixed reading as the scale rolls under it.
        const delta = signedAngle(angle - mark.degrees);
        const distance = Math.abs(delta);
        const opacity = clamp((distance - 14) / 10, 0, 1) * clamp((48 - distance) / 15, 0, 1);
        mark.label.style.opacity = opacity;

      }
    }
    function update(next,{emit=true}={}) {
      if (!dial.classList.contains('adjusted')) {
        dial.classList.add('adjusted');
        showScale();
      }
      angle = clamp(next, 0, 180);
      if(emit) signal('base',angle/180);
      if (!frame) frame = requestAnimationFrame(paintDial);
    }
    function contactAngle(event) {
      const rect = dial.getBoundingClientRect();
      const x = event.clientX - rect.left - rect.width / 2;
      const y = event.clientY - rect.top - rect.height / 2;
      return Math.hypot(x, y) > rect.width * .18 ? Math.atan2(y, x) * 180 / Math.PI : null;
    }
    dial.addEventListener('pointerdown', event => {
      if (pointer !== null || (event.pointerType === 'mouse' && event.button !== 0)) return;
      const next = contactAngle(event);
      if (next === null) return;
      pointer = event.pointerId;
      previousAngle = next;
      dial.setPointerCapture(pointer);
      dial.classList.add('is-dragging');
      showScale();
      if (event.pointerType !== 'touch') dial.focus({ preventScroll: true });
    });
    dial.addEventListener('pointermove', event => {
      if (event.pointerId !== pointer) return;
      const next = contactAngle(event);
      // Shortest signed step avoids a numerical jump across the 180° seam.
      if (next !== null && previousAngle !== null) update(angle + signedAngle(next - previousAngle));
      previousAngle = next;
    });
    const stop = event => {
      if (event?.pointerId !== undefined && event.pointerId !== pointer) return;
      const old = pointer;
      pointer = null;
      previousAngle = null;
      dial.classList.remove('is-dragging');
      showScale();
      if(old!==null && dial.hasPointerCapture(old)) dial.releasePointerCapture(old);
    };
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) dial.addEventListener(event, stop);
    window.addEventListener('blur', () => stop());
    document.addEventListener('vehicle-base-pose',event=>update(event.detail*180,{emit:false}));
    dial.addEventListener('keydown', event => {
      if (pointer !== null || !['Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      update(event.key === 'Home' ? 0 : 180);
    });
    for (const name of ['pointerenter', 'pointerleave', 'focus', 'blur']) dial.addEventListener(name, showScale);
    showScale();
    paintDial();
    return degrees => {
      if (pointer !== null) return;
      const next = clamp(angle + degrees, 0, 180);
      if (next !== angle) update(next);
    };
  }
  const jogBase = setupDial(document.querySelector('[data-turn="arm"]'));

  const transparency = byId('drive-transparency');
  const transparencyValue = byId('drive-transparency-value');
  function paintTransparency() {
    const value = transparency.valueAsNumber;
    byId('drive-stick').querySelector('.drive-fill').style.setProperty('--drive-fill-opacity', (100 - value) + '%');
    transparencyValue.value = value + '%';
    transparency.setAttribute('aria-valuetext', transparencyValue.value);
  }
  transparency.addEventListener('input', paintTransparency);
  paintTransparency();

  function setupStick(stick, control, reachRatio, axisSwitch) {
    const knob = stick.querySelector('.drive-knob');
    const fill = knob.querySelector('.drive-fill');
    const vectorOutput = stick.querySelector('.vector');
    let bounds = stick.getBoundingClientRect();
    let pointer = null;
    let grabX = 0, grabY = 0;
    let x = 0, y = 0;
    let targetX = 0, targetY = 0;
    let frame = 0, previousTime = 0;
    function paintVector() {
      const reach = bounds.width * reachRatio;
      knob.style.transform = 'translate3d(' + (x * reach) + 'px,' + (-y * reach) + 'px,0)';
      if (fill && Math.hypot(x, y) > .001) fill.style.transform = 'rotate(' + Math.atan2(-y, x) + 'rad)';
      const magnitude = Math.hypot(x, y);
      if (fill) fill.style.opacity = Math.min(1, magnitude * 3);
      stick.classList.toggle('moving', magnitude > .005);
      stick.dataset.x = x.toFixed(3);
      stick.dataset.y = y.toFixed(3);
      const value = 'X ' + x.toFixed(2) + '    Y ' + y.toFixed(2) + '    ' + Math.round(magnitude * 100) + '%';
      if (vectorOutput && vectorOutput.textContent !== value) vectorOutput.textContent = value;
    }
    function animateVector(time) {
      const elapsed = Math.min(34, Math.max(0, time - previousTime));
      previousTime = time;
      const returning = targetX === 0 && targetY === 0;
      const mix = pointer !== null ? 1 : 1 - Math.exp(-elapsed / (returning ? 46 : 28));
      x += (targetX - x) * mix;
      y += (targetY - y) * mix;
      if (Math.hypot(targetX - x, targetY - y) < .002) {
        x = targetX;
        y = targetY;
        frame = 0;
      } else {
        frame = requestAnimationFrame(animateVector);
      }
      paintVector();
    }
    function setVector(nextX, nextY, urgent=false, driveGain=1) {
      if (axisSwitch) {
        if (axisSwitch.checked) nextX = 0;
        else nextY = 0;
      }
      const radius = Math.max(1, Math.hypot(nextX, nextY));
      targetX = nextX / radius;
      targetY = nextY / radius;
      signal(control,[targetX * driveGain,targetY * driveGain],urgent);
      if (reducedMotion.matches) {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        x = targetX;
        y = targetY;
        paintVector();
      } else {
        if (!frame) previousTime = performance.now();
        if (!frame && (x !== targetX || y !== targetY)) frame = requestAnimationFrame(animateVector);
      }
    }
    function contactVector(event) {
      const reach = bounds.width * reachRatio || 1;
      return [(event.clientX - bounds.left - bounds.width / 2) / reach,
        (bounds.top + bounds.height / 2 - event.clientY) / reach];
    }
    stick.addEventListener('pointerdown', event => {
      if (pointer !== null || (event.pointerType === 'mouse' && (event.button !== 0 || !(event.buttons & 1)))) return;
      bounds = stick.getBoundingClientRect();
      const [nextX, nextY] = contactVector(event);
      const insideKnob = Math.hypot(nextX - x, nextY - y) * bounds.width * reachRatio <= knob.offsetWidth / 2;
      grabX = insideKnob ? nextX - x : 0;
      grabY = insideKnob ? nextY - y : 0;
      pointer = event.pointerId;
      stick.setPointerCapture(pointer);
      stick.classList.add('is-dragging');
      if (event.pointerType !== 'touch') stick.focus({ preventScroll: true });
      setVector(nextX - grabX, nextY - grabY);
    });
    stick.addEventListener('pointermove', event => {
      if (event.pointerId !== pointer) return;
      if (!stick.hasPointerCapture(pointer) || (event.pointerType === 'mouse' && !(event.buttons & 1))) {
        resetStick();
        return;
      }
      const [nextX, nextY] = contactVector(event);
      setVector(nextX - grabX, nextY - grabY);
    });
    const endStroke = event => {
      if (event.pointerId !== pointer) return;
      pointer = null;
      stick.classList.remove('is-dragging');
      setVector(0, 0, true);
    };
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) stick.addEventListener(event, endStroke);
    for (const event of ['pointerup', 'pointercancel']) window.addEventListener(event, endStroke, true);
    window.addEventListener('pointermove', event => {
      if (event.pointerId === pointer && event.pointerType === 'mouse' && !(event.buttons & 1)) resetStick();
    }, true);
    function resetStick() {
      const old = pointer;
      pointer = null;
      stick.classList.remove('is-dragging');
      if (frame) cancelAnimationFrame(frame);
      frame = x = y = targetX = targetY = 0;
      if(old!==null && stick.hasPointerCapture(old)) stick.releasePointerCapture(old);
      signal(control,[0,0],true);
      paintVector();
    }
    window.addEventListener('blur', resetStick);
    window.addEventListener('pagehide', resetStick);
    document.addEventListener('visibilitychange', resetStick);
    document.addEventListener('vehicle-reset-motors',resetStick);
    window.addEventListener('resize', () => {
      resetStick();
      bounds = stick.getBoundingClientRect();
      paintVector();
    });
    function paintMode() {
      stick.dataset.axis = axisSwitch.checked ? 'lift' : 'turn';
      stick.setAttribute('aria-label', axisSwitch.checked ?
        'Climb. Drag or use Up and Down.' : 'Turn. Drag or use Left and Right.');
    }
    if (axisSwitch) {
      axisSwitch.checked = false;
      axisSwitch.addEventListener('change', () => {
        paintMode();
        resetStick();
      });
      paintMode();
    }
    paintVector();
    return (nextX, nextY, urgent, climb) => {
      if (pointer !== null) return;
      if (axisSwitch && climb !== undefined && axisSwitch.checked !== climb) {
        axisSwitch.checked = climb;
        paintMode();
        if (climb) x = 0;
        else y = 0;
        urgent = true;
      }
      const magnitude = Math.hypot(nextX,nextY);
      const driveGain = control === 'translation' && magnitude > 0
        ? VehicleModel.driveDeflection(magnitude) / magnitude : 1;
      setVector(nextX, nextY, urgent, driveGain);
    };
  }
  const driveStick = byId('drive-stick');
  const directionStick = byId('direction-stick');
  const directionMode = byId('direction-mode');
  const driveKeys = setupStick(driveStick, 'translation', .15);
  const directionKeys = setupStick(directionStick, 'direction', .30, directionMode);

  const driveCodes = ['KeyW', 'KeyA', 'KeyS', 'KeyD'];
  const turnCodes = ['ArrowLeft', 'ArrowRight'];
  const liftCodes = ['ArrowUp', 'ArrowDown'];
  const directionCodes = [...turnCodes, ...liftCodes];
  const armCodes = ['KeyI', 'KeyJ', 'KeyK', 'KeyL'];
  const servoKeys = {
    Digit1: ['grip', 2], Digit2: ['grip', -2],
    Digit9: ['bucket', 2], Digit0: ['bucket', -2]
  };
  const keyboardCodes = [...driveCodes, ...directionCodes, ...armCodes, 'KeyQ', 'KeyE'];
  const pressed = new Set();
  const axis = (positive, negative) => Number(pressed.has(positive)) - Number(pressed.has(negative));
  let fullSpeed = false, shiftTap = null;
  let jogFrame = 0, jogTime = 0;

  function showDriveKeys(urgent=false) {
    const x = axis('KeyD','KeyA'), y = axis('KeyW','KeyS');
    const boosted = fullSpeed || pressed.has('ShiftLeft') || pressed.has('ShiftRight');
    const gain = (boosted ? 1 : .5) / Math.max(1, Math.hypot(x,y));
    driveKeys(x * gain, y * gain, urgent);
  }
  function showDirectionKeys(urgent=false) {
    const latest = [...pressed].findLast(code => directionCodes.includes(code));
    if (!latest) {
      directionKeys(0, 0, urgent);
      return;
    }
    const climb = liftCodes.includes(latest);
    directionKeys(climb ? 0 : axis('ArrowRight','ArrowLeft'),
      climb ? axis('ArrowUp','ArrowDown') : 0, urgent, climb);
  }
  function jogBy(dt) {
    const rotation = axis('KeyE','KeyQ');
    const x = axis('KeyL','KeyJ'), y = axis('KeyI','KeyK');
    if (rotation) jogBase(rotation * VehicleConsole.baseJogRate() * dt);
    if (x || y) {
      const distance = 75 * dt / Math.hypot(x,y);
      document.dispatchEvent(new CustomEvent('vehicle-jog-arm', {detail: [x * distance, y * distance]}));
    }
  }
  function jog(now) {
    jogBy(Math.min(.03, Math.max(0, (now - jogTime) / 1000)));
    jogTime = now;
    jogFrame = pressed.has('KeyQ') || pressed.has('KeyE') || armCodes.some(code => pressed.has(code))
      ? requestAnimationFrame(jog) : 0;
  }
  function forget(codes) {
    for (const code of codes) pressed.delete(code);
  }
  function clearKeyboard() {
    pressed.clear();
    fullSpeed = false;
    shiftTap = null;
    if (jogFrame) cancelAnimationFrame(jogFrame);
    jogFrame = 0;
  }
  function releaseKeyboard() {
    const driving = driveCodes.some(code => pressed.has(code));
    const steering = directionCodes.some(code => pressed.has(code));
    clearKeyboard();
    if (driving) driveKeys(0, 0, true);
    if (steering) directionKeys(0, 0, true);
  }
  const editing = target => target instanceof Element &&
    target.closest('input:not([type="checkbox"]):not([type="range"]), textarea, select, [contenteditable], dialog');

  driveStick.addEventListener('pointerdown', () => {
    if (driveStick.classList.contains('is-dragging')) forget(driveCodes);
  });
  directionStick.addEventListener('pointerdown', () => {
    if (directionStick.classList.contains('is-dragging')) forget(directionCodes);
  });
  directionMode.addEventListener('change', () => forget(directionCodes));
  document.addEventListener('vehicle-reset-motors', clearKeyboard);
  document.addEventListener('vehicle-reset-arm-jog', () => forget(armCodes));
  document.addEventListener('vehicle-servo-state', () => forget([...armCodes,'KeyQ','KeyE',...Object.keys(servoKeys)]));
  document.addEventListener('focusin', event => {
    if (editing(event.target)) releaseKeyboard();
  });
  byId('console-setting').addEventListener('beforetoggle', event => {
    if (event.newState === 'open') releaseKeyboard();
  });

  document.addEventListener('keydown', event => {
    const {code} = event;
    if (document.hidden || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey ||
        editing(event.target) || document.querySelector('dialog[open], #console-setting:popover-open')) return;
    if (directionCodes.includes(code) && event.target instanceof Element &&
        event.target.matches('input[type="range"]:focus-visible')) return;
    const shift = code === 'ShiftLeft' || code === 'ShiftRight';
    const servo = Object.hasOwn(servoKeys,code) ? servoKeys[code] : null;
    if (servo) {
      event.preventDefault();
      shiftTap = null;
      if (!event.repeat) pressed.add(code);
      if (!pressed.has(code)) return;
      const [name,steps] = servo;
      const input = document.querySelector('[data-servo="'+name+'"] input');
      if (input.disabled || input.closest('.range-control').matches('.is-touching,:active')) return;
      const before = input.value;
      input.stepUp(steps);
      if (input.value !== before) input.dispatchEvent(new Event('input',{bubbles:true}));
      return;
    }
    if (!shift && !keyboardCodes.includes(code)) {
      shiftTap = null;
      return;
    }
    event.preventDefault();
    if (event.repeat || pressed.has(code)) return;
    if ((driveCodes.includes(code) && driveStick.classList.contains('is-dragging')) ||
        (directionCodes.includes(code) && directionStick.classList.contains('is-dragging'))) return;
    if (shift) shiftTap = pressed.size === 0 ? code : null;
    else shiftTap = null;
    pressed.add(code);
    if (driveCodes.includes(code) || (shift && driveCodes.some(key => pressed.has(key)))) showDriveKeys();
    if (directionCodes.includes(code)) showDirectionKeys();
    if ((armCodes.includes(code) || code === 'KeyQ' || code === 'KeyE') && !jogFrame) {
      jogBy(1 / 60);
      jogTime = performance.now();
      jogFrame = requestAnimationFrame(jog);
    }
  });
  window.addEventListener('keyup', event => {
    const {code} = event;
    if (!pressed.delete(code)) return;
    const shift = code === 'ShiftLeft' || code === 'ShiftRight';
    if (shiftTap === code) fullSpeed = !fullSpeed;
    if (shift) shiftTap = null;
    if (driveCodes.includes(code) || (shift && driveCodes.some(key => pressed.has(key)))) showDriveKeys(true);
    if (directionCodes.includes(code)) showDirectionKeys(true);
  }, true);

  const channels = byId('preview-sliders');
  const template = byId('servo-preview');
  for (const [name,label] of [['shoulder','Shoulder'],['elbow','Elbow'],['grip','Gripper'],['bucket','Bucket']]) {
    const channel = template.content.firstElementChild.cloneNode(true);
    const input = channel.querySelector('input');
    const output = channel.querySelector('output');
    output.value = input.value;
    channel.dataset.servo = name;
    channel.querySelector('.servo-name').textContent = label;
    input.setAttribute('aria-label',label+' pulse width');
    if(name==='grip' || name==='bucket') {
      input.setAttribute('aria-keyshortcuts',name === 'grip' ? '1 2' : '9 0');
      input.title = name === 'grip' ? 'Gripper (1 / 2)' : 'Bucket (9 / 0)';
    }
    input.addEventListener('input', () => signal(name,input.valueAsNumber));
    channels.append(channel);
  }
  for(const axis of ['x','y']) {
    const channel=template.content.firstElementChild.cloneNode(true);
    const input=channel.querySelector('input');
    channel.dataset.coordinate=axis;
    input.setAttribute('aria-label',axis.toUpperCase()+' axis position in millimeters');
    input.setAttribute('aria-orientation',axis==='x'?'horizontal':'vertical');
    input.step='1';
    input.addEventListener('input',()=>document.dispatchEvent(new CustomEvent('vehicle-axis-arm',{
      detail:{axis,value:input.valueAsNumber}
    })));
    byId('arm-axis-'+axis).append(channel);
  }
})();
