/** 邮戳图片 · 同类对比。比例基于各自的适应窗口尺寸，只在本次预览内保留。 */
const GalleryCompare = (function () {
  'use strict';
  const $ = id => document.getElementById('gc-' + id);
  const overlay = $('overlay');
  const views = $('views');
  const minZoom = 0.1, maxZoom = 24;
  // 使用对数刻度，让常用比例在滑动条上也有足够的调节空间。
  const zoomTick = value => Math.round(Math.log(value) * 1000);
  let pool = [], panels = [], active = 0, stacked = false, drag = null;
  let previousOverflow, previousFocus;

  function createPanel(item) {
    const img = new Image();
    img.alt = item.file;
    img.draggable = false;
    const status = document.createElement('span');
    status.className = 'gc-status';
    status.textContent = '加载中…';
    img.onload = () => { status.hidden = true; };
    img.onerror = () => {
      img.hidden = true;
      status.textContent = '原图缺失或无法读取 · ' + item.file;
    };
    img.src = item.src;
    return { item, img, status, x: 0, y: 0, zoom: 1, angle: 0 };
  }

  function paint(p) {
    p.img.style.transform = `translate(${p.x}px, ${p.y}px) scale(${p.zoom}) rotate(${p.angle}deg)`;
    p.stats.textContent = Math.round(p.zoom * 100) + '%';
    p.zoomSlider.value = zoomTick(p.zoom);
    p.zoomSlider.setAttribute('aria-valuetext', p.stats.textContent);
  }

  function activate(i) {
    active = i;
    if (stacked) $('pan-label').textContent = i ? '平移上图' : '平移底图';
    panels.forEach((p, n) => {
      p.card.classList.toggle('gc-active', i === n);
      p.pick.setAttribute('aria-pressed', String(i === n));
    });
  }

  function makeCard(p, i) {
    const card = p.card = document.createElement('div');
    card.className = 'gc-card';
    card.innerHTML = `<div class="gc-row">
        <button type="button" class="btn-small gc-pick"></button>
        <select class="form-select" aria-label="选择第 ${i + 1} 张图片"></select>
        <button type="button" class="btn-small gc-remove" aria-label="移除第 ${i + 1} 张">×</button>
      </div>
      <div class="gc-info"></div>
      <div class="gc-row">
        <label>旋转 <input type="number" class="form-input" step="0.1" aria-label="第 ${i + 1} 张旋转角度">°</label>
        <input type="range" class="gc-angle" min="-180" max="180" step="0.1" aria-label="第 ${i + 1} 张角度滑块">
      </div>
      <div class="gc-row gc-zoom-row">
        <span>缩放</span>
        <input type="range" class="gc-zoom" min="${zoomTick(minZoom)}" max="${zoomTick(maxZoom)}" aria-label="第 ${i + 1} 张缩放比例">
        <output></output>
      </div>`;
    const { item } = p;
    p.stats = card.querySelector('output');
    const zoomSlider = p.zoomSlider = card.querySelector('.gc-zoom');
    let single = false;
    zoomSlider.onpointerdown = zoomSlider.onkeydown = e => { single = e.shiftKey; };
    zoomSlider.oninput = () => {
      activate(i);
      const value = zoomSlider.valueAsNumber;
      const scale = value === zoomTick(minZoom) ? minZoom
        : value === zoomTick(maxZoom) ? maxZoom : Math.exp(value / 1000);
      zoom(scale / p.zoom, 0, 0, single);
    };
    p.pick = card.querySelector('.gc-pick');
    p.pick.textContent = stacked ? (i ? '上图' : '底图') : '图 ' + (i + 1);
    p.pick.title = '设为当前调整的图片';
    card.addEventListener('pointerdown', () => activate(i));
    p.pick.onclick = () => activate(i);
    const choose = card.querySelector('select');
    if (i === 0) {
      choose.replaceWith(Object.assign(document.createElement('span'), { className: 'gc-file', textContent: item.file, title: item.file }));
    } else {
      pool.forEach((candidate, j) => {
        if (candidate !== item && panels.some(other => other.item === candidate)) return;
        const text = [candidate.date, candidate.file].filter(Boolean).join(' · ');
        choose.add(new Option(text, String(j), false, candidate === item));
      });
      choose.disabled = choose.options.length < 2;
      choose.title = item.file;
      choose.onchange = () => {
        panels[i] = createPanel(pool[Number(choose.value)]);
        layout(i);
      };
    }
    const remove = card.querySelector('.gc-remove');
    remove.hidden = !i || panels.length <= 2;
    remove.onclick = () => { panels.splice(i, 1); layout(0); };
    const info = card.querySelector('.gc-info');
    info.textContent = `网点 ${item.office}　${item.meter ? '打印' : '盖销'} ${item.date}　戳号 ${item.number}　材质 ${item.material}`;
    info.title = info.textContent;
    const number = card.querySelector('[type=number]');
    const slider = card.querySelector('.gc-angle');
    number.value = slider.value = p.angle;
    slider.oninput = () => {
      activate(i);
      p.angle = Number(slider.value);
      number.value = p.angle;
      paint(p);
    };
    number.oninput = () => {
      activate(i);
      if (!Number.isFinite(number.valueAsNumber)) return;
      p.angle = number.valueAsNumber % 360;
      if (p.angle > 180) p.angle -= 360;
      if (p.angle < -180) p.angle += 360;
      slider.value = p.angle;
      paint(p);
    };
    number.onchange = () => { number.value = p.angle; };
    return card;
  }

  function blend() {
    $('opacity').textContent = $('alpha').value + '%';
    panels[1].img.style.opacity = stacked ? 1 - Number($('alpha').value) / 100 : 1;
  }

  function guides() {
    views.classList.toggle('gc-cross', $('cross').checked);
    views.classList.toggle('gc-lines', $('lines').checked);
    $('guides').hidden = !$('lines').checked;
    views.style.setProperty('--gx', $('x').value + '%');
    views.style.setProperty('--gy', $('y').value + '%');
  }

  function layout(selected) {
    drag = null;
    overlay.style.setProperty('--gc-count', panels.length);
    $('stack').hidden = panels.length !== 2;
    $('stack').textContent = stacked ? '并排' : '叠加';
    $('stack').setAttribute('aria-pressed', String(stacked));
    $('blend').hidden = !stacked;
    $('pan').hidden = !stacked;
    $('add').hidden = stacked || panels.length === Math.min(4, pool.length);
    $('cards').replaceChildren(...panels.map(makeCard));
    views.replaceChildren();
    views.classList.toggle('gc-stacked', stacked);
    panels.forEach((p, i) => {
      if (!stacked || !i) {
        const stage = document.createElement('div');
        stage.className = 'gc-stage';
        stage.dataset.index = i;
        views.append(stage);
      }
      views.lastElementChild.append(p.img, p.status);
      paint(p);
    });
    activate(selected);
    blend();
    guides();
    if (stacked) views.focus({ preventScroll: true });
  }

  // 围绕鼠标指向的同一视窗位置缩放，联动时保持手工对齐后的相对比例。
  function targets(single) {
    return $('sync').checked && !single ? panels : [panels[active]];
  }

  function zoom(factor, x = 0, y = 0, single = false) {
    const group = targets(single);
    const lower = Math.max(...group.map(p => minZoom / p.zoom));
    const upper = Math.min(...group.map(p => maxZoom / p.zoom));
    factor = Math.min(upper, Math.max(lower, factor));
    for (const p of group) {
      p.x = x + (p.x - x) * factor;
      p.y = y + (p.y - y) * factor;
      p.zoom *= factor;
      paint(p);
    }
  }

  function move(p, dx, dy) {
    p.x += dx;
    p.y += dy;
    paint(p);
  }

  // 方向微调只移动选中的图，即使已开启同步拖动也能校正相对位置。
  const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  function nudge(key, fast) {
    const [dx, dy] = directions[key];
    const step = fast ? 10 : 1;
    move(panels[active], dx * step, dy * step);
  }
  $('pan').onclick = e => {
    const button = e.target.closest('[data-pan]');
    if (button) nudge(button.dataset.pan, e.shiftKey);
  };
  $('center').onclick = () => {
    const p = panels[active];
    p.x = p.y = 0;
    paint(p);
  };

  views.addEventListener('wheel', e => {
    const stage = e.target.closest('.gc-stage');
    if (!stage || !e.deltaY) return;
    e.preventDefault();
    if (!stacked) activate(Number(stage.dataset.index));
    const rect = stage.getBoundingClientRect();
    zoom(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX - rect.left - rect.width / 2,
      e.clientY - rect.top - rect.height / 2, e.shiftKey);
  }, { passive: false });
  views.onpointerdown = e => {
    const stage = e.target.closest('.gc-stage');
    if (!stage || e.button !== 0 || drag) return;
    if (stacked) views.focus({ preventScroll: true });
    if (!stacked) activate(Number(stage.dataset.index));
    views.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, group: targets(e.shiftKey) };
  };
  views.onpointermove = e => {
    if (!drag || drag.id !== e.pointerId) return;
    for (const p of drag.group) {
      move(p, e.clientX - drag.x, e.clientY - drag.y);
    }
    drag.x = e.clientX;
    drag.y = e.clientY;
  };
  views.onlostpointercapture = e => { if (drag?.id === e.pointerId) drag = null; };

  function reset() {
    stacked = false;
    $('sync').checked = true;
    $('cross').checked = $('lines').checked = false;
    $('alpha').value = 50;
    $('x').value = $('y').value = 35;
    panels.forEach(p => Object.assign(p, { x: 0, y: 0, zoom: 1, angle: 0 }));
    layout(0);
  }

  function open(items, label, returnTo) {
    if (items.length < 2) return;
    pool = items;
    panels = items.slice(0, 2).map(createPanel);
    $('title').textContent = label + ' · 同类对比';
    previousFocus = returnTo;
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    overlay.classList.add('active');
    reset();
    $('close').focus({ preventScroll: true });
  }

  function close() {
    if (!panels.length) return false;
    overlay.classList.remove('active');
    $('cards').replaceChildren();
    views.replaceChildren();
    pool = [];
    panels = [];
    drag = null;
    document.body.style.overflow = previousOverflow;
    previousFocus?.focus({ preventScroll: true });
    previousFocus = null;
    return true;
  }

  $('stack').onclick = () => {
    stacked = !stacked;
    $('sync').checked = !stacked;
    layout(stacked ? 1 : active);
  };
  $('add').onclick = () => {
    const item = pool.find(it => !panels.some(p => p.item === it));
    if (!item || stacked || panels.length >= 4) return;
    panels.push(createPanel(item));
    layout(panels.length - 1);
  };
  $('alpha').oninput = blend;
  $('cross').onchange = $('lines').onchange = $('x').oninput = $('y').oninput = guides;
  $('less').onclick = () => zoom(0.8);
  $('more').onclick = () => zoom(1.25);
  $('reset').onclick = reset;
  $('close').onclick = close;
  overlay.onclick = e => { if (e.target === overlay) close(); };
  overlay.onkeydown = e => {
    if (stacked && Object.hasOwn(directions, e.key) && !e.altKey && !e.ctrlKey && !e.metaKey
        && !e.target.closest('select, input:not([type=checkbox]), textarea, [contenteditable]')) {
      e.preventDefault();
      e.stopPropagation();
      nudge(e.key, e.shiftKey);
      return;
    }
    if (e.key !== 'Tab') return;
    const controls = [...overlay.querySelectorAll('button:enabled, input:enabled, select:enabled')]
      .filter(el => el.getClientRects().length);
    const first = controls[0], last = controls[controls.length - 1];
    if (e.target === (e.shiftKey ? first : last)) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    }
  };
  return { open, close };
})();
