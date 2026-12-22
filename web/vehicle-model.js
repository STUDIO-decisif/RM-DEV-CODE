'use strict';

const VehicleModel = (() => {
  const zero = Object.freeze(Array(8).fill(0));
  const auxNames = ['base', 'grip', 'bucket'];
  const homeRate = 450;
  const defaults = {
    version: 12,
    armRates: [1800,1800],
    mineralRate: 900,
    // Role order: front left/right, rear left/right, middle left/right.
    wheels: [1, 2, 5, 6, 3, 4],
    wheelSigns: [1, 1, 1, 1, 1, 1],
    wheelGains: [1, 1, 1, 1, 1, 1],
    middleYaw: .5,
    maxDrive: 40,
    liftSigns: [1, 1],
    liftDuty: 25,
    aux: {
      base: { channel: 3, min: 500, max: 2500, start: 2500, rate: 900, acceleration: 3000, reverse: false },
      grip: { channel: 4, min: 1150, max: 2110, start: 1500, rate: 1100, acceleration: 3600, reverse: false },
      bucket: { channel: 5, min: 930, max: 2030, start: 930, rate: 600, acceleration: 2000, reverse: false }
    }
  };
  const isBetween = (value, low, high) => Number.isFinite(value) && value >= low && value <= high;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const signList = (values, length) => Array.isArray(values) && values.length === length &&
    values.every(value => value === 1 || value === -1);
  const translationDeadzone = .06;

  function validate(config, armChannels=[]) {
    const check = (ok, message) => { if (!ok) throw Error(message); };
    check(config && typeof config === 'object', 'Vehicle settings must be a JSON object.');
    check(Array.isArray(config.wheels) && config.wheels.length === 6 &&
      new Set(config.wheels).size === 6 &&
      config.wheels.every(n => Number.isInteger(n) && isBetween(n, 1, 6)), 'Assign a different channel from M1–M6 to each wheel.');
    check(signList(config.wheelSigns, 6) && signList(config.liftSigns, 2), 'Motor polarity must be 1 or -1.');
    check(Array.isArray(config.wheelGains) && config.wheelGains.length === 6 &&
      config.wheelGains.every(value => isBetween(value, .1, 2)), 'Wheel gains must be between 0.1 and 2.');
    check(isBetween(config.middleYaw, 0, 2), 'Middle wheel yaw gain must be between 0 and 2.');
    check([config.maxDrive, config.liftDuty].every(value =>
      Number.isInteger(value) && isBetween(value, 1, 100)), 'Drive and climb PWM limits must be integers from 1 to 100.');
    const channels = [...armChannels];
    for (const name of auxNames) {
      const servo = config.aux?.[name];
      check(servo && Number.isInteger(servo.channel) && isBetween(servo.channel, 1, 5),
        'Set a servo channel for each of the base, gripper, and bucket.');
      channels.push(servo.channel);
      check(servo.min < servo.max && [servo.min, servo.max, servo.start].every(n =>
        isBetween(n, 500, 2500) && n % 10 === 0) && isBetween(servo.start, servo.min, servo.max),
      'Use 10 µs steps from 500–2500 µs and keep the starting pulse within the limits.');
      if(name==='grip') check(servo.min>=defaults.aux.grip.min && servo.max<=defaults.aux.grip.max, 'Gripper PWM must be within 1150–2110 µs.');
      if(name==='bucket') {
        const {min,max,start}=defaults.aux.bucket;
        check(servo.min===min && servo.max===max && servo.start===start,
          'Bucket PWM limits are 930–2030 µs, with a 930 µs starting pulse.');
      }
      check(isBetween(servo.rate, 10, 4000) && isBetween(servo.acceleration, 10, 16000) &&
        typeof servo.reverse === 'boolean', 'Invalid servo speed, acceleration, or reverse setting.');
    }
    check(new Set(channels).size === channels.length, 'Assign each arm axis, the base, the gripper, and the bucket a different channel.');
    config.armRates ??= [...defaults.armRates];
    check(Array.isArray(config.armRates) && config.armRates.length===2 &&
      isBetween(config.armRates[0],10,4000) &&
      isBetween(config.armRates[1],10,4000), 'Arm speeds must be 10–4000 µs/s.');
    config.mineralRate ??= defaults.mineralRate;
    check(isBetween(config.mineralRate,200,3000),'Mineral speed must be 200–3000 µs/s.');
    return config;
  }

  function deadzone(value, threshold) {
    return Math.sign(value) * Math.max(0, Math.abs(value) - threshold) / (1 - threshold);
  }

  function driveDeflection(speed) {
    return speed === 0 ? 0 : translationDeadzone + speed * (1 - translationDeadzone);
  }

  function mix(x, y, rotation, lift, config) {
    // X right, Y forward, positive rotation clockwise. Rollers in X layout.
    const radius = Math.hypot(x, y);
    if (radius > 0) {
      const gain = deadzone(Math.min(1, radius), translationDeadzone) / radius;
      x *= gain;
      y *= gain;
    }
    const turn = clamp(rotation, -1, 1);
    const middleTurn = turn * config.middleYaw;
    const speed = [y + x + turn, y - x - turn, y - x + turn, y + x - turn,
                   y + middleTurn, y - middleTurn]
      .map((value, i) => value * config.wheelGains[i]);
    const scale = config.maxDrive / Math.max(1, ...speed.map(Math.abs));
    const duty = zero.slice();
    speed.forEach((value, i) => {
      duty[config.wheels[i] - 1] = Math.round(value * scale * config.wheelSigns[i]) || 0;
    });
    const liftPwm = Math.round(Math.abs(clamp(lift, -1, 1)) * config.liftDuty) * Math.sign(lift);
    duty[6] = liftPwm * config.liftSigns[0] || 0;
    duty[7] = liftPwm * config.liftSigns[1] || 0;
    return duty;
  }

  function motorFrame(sequence, duty) {
    if (duty.length !== 8 || duty.some(value => !Number.isInteger(value) || Math.abs(value) > 100)) {
      throw Error('Motor PWM is out of range.');
    }
    const hex = value => value.toString(16).padStart(2, '0').toUpperCase();
    const body = 'D' + hex(sequence & 255) + duty.map(value => hex(value + 100)).join('');
    let crc = 0;
    for (const char of body) {
      crc ^= char.charCodeAt(0);
      for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ (crc & 128 ? 7 : 0)) & 255;
    }
    return body + hex(crc);
  }

  return { auxNames, defaults, homeRate, validate, mix, motorFrame, zero, clamp, driveDeflection };
})();

if (typeof module !== 'undefined') module.exports = VehicleModel;
