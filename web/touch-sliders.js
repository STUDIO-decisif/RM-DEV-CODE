'use strict';

(() => {
  for (const control of document.querySelectorAll('.range-control')) {
    const input = control.querySelector('input');
    const channel = control.closest('.channel');
    let finger = null;

    const available = () => !input.disabled && !channel.hidden;
    const release = () => {
      const pointerId = finger;
      finger = null;
      control.classList.remove('is-touching');
      if (control.hasPointerCapture(pointerId)) control.releasePointerCapture(pointerId);
    };
    const update = event => {
      const { bottom, left, width, height } = input.getBoundingClientRect();
      const horizontal=channel.dataset.coordinate==='x';
      const thumbHeight = parseFloat(getComputedStyle(input).getPropertyValue('--thumb-height'));
      const travel = (horizontal?width:height) - thumbHeight;
      if (travel <= 0) return;

      const fraction = Math.min(1, Math.max(0, ((horizontal?event.clientX-left:bottom-event.clientY) - thumbHeight / 2) / travel));
      const min = Number(input.min);
      const max = Number(input.max);
      const step = Number(input.step);
      const value = min + Math.round(fraction * (max - min) / step) * step;
      if (value === input.valueAsNumber) return;
      input.valueAsNumber = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    // Capture each contact before the native range handles it. Mouse and keyboard keep
    // using the native input, and no primary-pointer check filters out a second finger.
    control.addEventListener('pointerdown', event => {
      if (event.pointerType !== 'touch' || !available()) return;
      event.preventDefault();
      if (finger !== null) return;
      control.setPointerCapture(event.pointerId);
      finger = event.pointerId;
      control.classList.add('is-touching');
      update(event);
    }, { capture: true });

    control.addEventListener('pointermove', event => {
      if (event.pointerId !== finger) return;
      if (!available()) {
        release();
        return;
      }
      update(event);
    });

    const end = event => {
      if (event.pointerId === finger) release();
    };
    control.addEventListener('pointerup', end);
    control.addEventListener('pointercancel', end);
    control.addEventListener('lostpointercapture', event => {
      if (event.target === control) end(event);
    });

    const state = new MutationObserver(() => {
      if (finger !== null && !available()) release();
    });
    state.observe(input, { attributeFilter: ['disabled'] });
    state.observe(channel, { attributeFilter: ['hidden'] });
  }
})();
