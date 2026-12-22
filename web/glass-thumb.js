'use strict';

(() => {
  // The same wavelength samples and color weights as the large Glass Study pane.
  const spectrum = [
    [420, [.49, .12, 1]], [450, [.23, .31, 1]], [475, [.10, .61, 1]],
    [500, [.08, .94, .73]], [530, [.26, 1, .18]], [560, [.78, 1, .06]],
    [585, [1, .83, .08]], [615, [1, .45, .06]], [660, [1, .13, .10]]
  ];
  const redIndex = 1 / 660 ** 2;
  const violetIndex = 1 / 420 ** 2;
  const relativeIndex = wavelength => (1 / wavelength ** 2 - redIndex) / (violetIndex - redIndex);
  const filterTemplate = document.getElementById('slider-glass-optics');
  const mapTemplate = document.getElementById('slider-glass-map');
  const thumbHeight = Number(mapTemplate.getAttribute('height'));
  const radius = 3;
  const rimWidth = 4;
  const refractionScale = 11.5;
  const dispersionSpread = 28;
  const displacementScale = 32;
  const followRate = 30;
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) return;

  function buildDisplacementMap(width, height) {
    canvas.width = width * 3;
    canvas.height = height * 3;
    const offsets = context.createImageData(canvas.width, canvas.height);

    // Use the original pane's bevel with a fixed depth and radius in CSS pixels.
    // Red and green encode signed sample offsets; blue masks the reflected rim.
    for (let y = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++) {
        const cx = (x + .5) / 3 - width / 2;
        const cy = (y + .5) / 3 - height / 2;
        const qx = Math.abs(cx) - (width / 2 - radius);
        const qy = Math.abs(cy) - (height / 2 - radius);
        const nx = Math.max(0, qx);
        const ny = Math.max(0, qy);
        const length = (nx ** 4 + ny ** 4) ** .25;
        const normalLength = Math.hypot(nx ** 3, ny ** 3);
        const edgeDistance = radius - length - Math.min(0, Math.max(qx, qy));
        const depth = edgeDistance / rimWidth;
        const rim = depth > 0 && depth < 1 ? Math.sin(Math.PI * depth) : 0;
        const strength = 13 * rim;
        const normalX = normalLength ? nx ** 3 / normalLength : Number(qx > qy);
        const normalY = normalLength ? ny ** 3 / normalLength : Number(qy >= qx);
        // The curved shoulder bends the narrow rail sideways as well as along its length.
        const shoulder = .60 * Math.tanh(cx / 4) * normalY;
        const dx = -strength * (Math.sign(cx) * normalX + shoulder);
        const dy = -strength * Math.sign(cy) * normalY;
        const pixel = (y * canvas.width + x) * 4;
        offsets.data[pixel] = 255 * (.5 + dx / displacementScale);
        offsets.data[pixel + 1] = 255 * (.5 + dy / displacementScale);
        offsets.data[pixel + 2] = 255 * rim ** 2;
        offsets.data[pixel + 3] = 255;
      }
    }
    context.putImageData(offsets, 0, 0);
    return canvas.toDataURL();
  }

  // Normalize each color channel when all wavelength samples land on the same point.
  const gain = [0, 1, 2].map(channel => spectrum.length /
    spectrum.reduce((sum, [, color]) => sum + color[channel], 0));
  const transmission = spectrum.map(([wavelength, [red, green, blue]], index) => {
    const scale = refractionScale + dispersionSpread * (relativeIndex(wavelength) - .5);
    return `<feDisplacementMap in="SourceGraphic" in2="offsets" scale="${scale}"
        xChannelSelector="R" yChannelSelector="G" result="shift-${index}"/>
      <feColorMatrix in="shift-${index}" type="matrix"
        values="${red} 0 0 0 0  0 ${green} 0 0 0  0 0 ${blue} 0 0  0 0 0 ${1 / spectrum.length} 0"
        result="${index ? 'band-' : 'sum-'}${index}"/>
      ${index ? `<feComposite in="sum-${index - 1}" in2="band-${index}"
        operator="arithmetic" k2="1" k3="1" result="sum-${index}"/>` : ''}`;
  }).join('');
  mapTemplate.insertAdjacentHTML('afterend', transmission + `
    <feColorMatrix in="sum-${spectrum.length - 1}" type="matrix" result="transmission"
      values="${gain[0]} 0 0 0 0  0 ${gain[1]} 0 0 0  0 0 ${gain[2]} 0 0  0 0 0 1 0"/>`);

  const filters = new Map();
  function filterFor(width, height) {
    const key = width + 'x' + height;
    if (filters.has(key)) return filters.get(key);

    const filter = filterTemplate.cloneNode(true);
    filter.id = 'slider-glass-' + key;
    const map = filter.querySelector('feImage');
    map.removeAttribute('id');
    map.setAttribute('href', buildDisplacementMap(width, height));
    for (const node of [filter, map]) {
      node.setAttribute('width', width);
      node.setAttribute('height', height);
    }
    filterTemplate.after(filter);
    const reference = 'url(#' + filter.id + ')';
    filters.set(key, reference);
    return reference;
  }

  // Precompute the fixed corner curves. The sides can move by fractions of a pixel
  // without re-encoding the displacement image or rounding the visible outline.
  const cornerOffsets = Array.from({ length: 4 }, (_, corner) =>
    Array.from({ length: 17 }, (_, step) => {
      const angle = (corner - 1) * Math.PI / 2 + step * Math.PI / 32;
      const offset = value => radius * Math.sign(value) * Math.sqrt(Math.abs(value));
      return [offset(Math.cos(angle)), offset(Math.sin(angle))];
    })
  );
  function outlineFor(width, height) {
    const corners = [
      [width - radius, radius],
      [width - radius, height - radius],
      [radius, height - radius],
      [radius, radius]
    ];
    return corners.flatMap(([x, y], corner) =>
      cornerOffsets[corner].map(([dx, dy]) => [(x + dx).toFixed(3), (y + dy).toFixed(3)])
    );
  }

  function glassPane(lens) {
    const scene = lens.querySelector('.lens-scene');
    return {
      lens, scene,
      backdrop: scene.querySelector('.lens-scene-bg'),
      outline: lens.querySelector('.lens-outline'),
      width: 0,
      height: 0
    };
  }

  function sizePane(pane, width, height) {
    if (!width || !height || (width === pane.width && height === pane.height)) return false;
    pane.width = width;
    pane.height = height;
    const reference = filterFor(Math.ceil(width), Math.ceil(height));
    if (pane.scene.getAttribute('filter') !== reference) pane.scene.setAttribute('filter', reference);
    const points = outlineFor(width, height);
    pane.outline.setAttribute('points', points.join(' '));
    const clip = points.map(([x, y]) => x + 'px ' + y + 'px').join(',');
    pane.lens.style.setProperty('--lens-shape', 'polygon(' + clip + ')');
    pane.backdrop.setAttribute('width', width + 16);
    pane.backdrop.setAttribute('height', height + 16);
    return true;
  }

  for (const control of document.querySelectorAll('.range-control')) {
    const input = control.querySelector('input');
    const channel = control.closest('.channel');
    const track = control.parentElement;
    const sliderPane = glassPane(control.querySelector('.range-lens'));
    const sampledRail = sliderPane.scene.querySelector('.lens-scene-rail');
    const scaleMarks = Array.from(track.querySelectorAll('.scale span'));
    const metrics = channel.querySelector('.metrics');
    const outputs = Array.from(metrics.querySelectorAll('output'));
    const style = getComputedStyle(control);
    const railStroke = parseFloat(style.getPropertyValue('--rail-stroke'));
    const railInsideWidth = parseFloat(style.getPropertyValue('--rail-width')) - railStroke;
    sampledRail.setAttribute('width', railInsideWidth);
    sampledRail.setAttribute('rx', railInsideWidth / 2);
    let travel = 0;
    let position = null;
    let target = 0;
    let velocity = 0;
    let frame = 0;
    let lastTime = 0;
    let readoutsVisible = false;

    const paintScale = () => {
      if (!readoutsVisible || position === null || !travel) return;
      scaleMarks.forEach((mark, index) => {
        const markPosition = index / (scaleMarks.length - 1);
        const distance = Math.abs(markPosition - position) * travel;
        const clear = Math.max(0, Math.min(1, (distance - 18) / 14));
        const opacity = clear * clear * (3 - 2 * clear);
        mark.style.setProperty('--mark-opacity', opacity.toFixed(3));
      });
    };
    const revealReadouts = () => {
      if (readoutsVisible) return;
      readoutsVisible = true;
      track.classList.add('has-readouts');
      paintScale();
    };

    const paint = () => {
      track.style.setProperty('--lens-position', String(position));
      sampledRail.setAttribute('y', (sliderPane.height + railStroke) / 2 - position * travel);
      paintScale();
    };
    const settle = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      position = target;
      velocity = 0;
      paint();
    };
    const animate = time => {
      frame = 0;
      if (reduceMotion.matches || input.disabled || channel.hidden) {
        settle();
        return;
      }
      const elapsed = Math.max(0, Math.min((time - lastTime) / 1000, .05));
      lastTime = time;
      const error = position - target;
      const momentum = velocity + followRate * error;
      const decay = Math.exp(-followRate * elapsed);
      // A critically damped spring follows the changing target without overshooting.
      const nextError = (error + momentum * elapsed) * decay;
      velocity = (velocity - followRate * momentum * elapsed) * decay;
      if (error * nextError <= 0 || (Math.abs(nextError) < .0005 && Math.abs(velocity) < .02)) {
        settle();
        return;
      }
      position = Math.max(0, Math.min(1, target + nextError));
      paint();
      frame = requestAnimationFrame(animate);
    };
    const updateTarget = () => {
      const span = Number(input.max) - Number(input.min);
      target = (Number(input.max) - input.valueAsNumber) / span;
      if (position === null || reduceMotion.matches || input.disabled || channel.hidden) {
        settle();
      } else if (!frame && position !== target) {
        lastTime = performance.now();
        frame = requestAnimationFrame(animate);
      }
    };
    input.addEventListener('input', () => {
      revealReadouts();
      updateTarget();
    });
    input.addEventListener('focus', () => {
      if (input.matches(':focus-visible')) revealReadouts();
    });
    control.addEventListener('pointerenter', event => {
      if (event.pointerType !== 'touch') revealReadouts();
    });

    // The original controller also assigns input.value on board reads and reset,
    // then updates this row's outputs. Follow that render without changing serial I/O.
    const state = new MutationObserver(() => {
      if (control.classList.contains('is-touching') || outputs.some(output => output.textContent !== '—')) {
        revealReadouts();
      }
      updateTarget();
    });
    state.observe(metrics, { childList: true, subtree: true });
    state.observe(input, { attributeFilter: ['disabled'] });
    state.observe(channel, { attributeFilter: ['hidden'] });
    state.observe(control, { attributeFilter: ['class'] });
    const resize = new ResizeObserver(entries => {
      for (const { target: element, contentRect: { width, height } } of entries) {
        if (element === control) {
          travel = Math.max(0, height - thumbHeight);
          sampledRail.setAttribute('height', Math.max(0, travel - railStroke));
        } else if (sizePane(sliderPane, width, height)) {
          sampledRail.setAttribute('x', (width - railInsideWidth) / 2);
        }
      }
      // Sample the rail at the displayed position so it stays aligned during the animation.
      paint();
    });
    resize.observe(control);
    resize.observe(sliderPane.lens);
    updateTarget();
    control.classList.add('has-lens');
    track.classList.add('has-optics');
  }
})();
