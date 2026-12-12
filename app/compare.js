(() => {
  let current = null;

  function element(tag, name, text) {
    const node = document.createElement(tag);
    node.className = `sc-${name}`;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function imageUrl(value) {
    if (typeof value !== 'string' || !value.trim()) return '';
    try {
      const url = new URL(value, document.baseURI);
      if (['https:', 'http:', 'blob:'].includes(url.protocol) || /^data:image\//i.test(value)) return url.href;
    } catch { /* Show the same fallback as a failed request. */ }
    return '';
  }

  function close() {
    if (!current) return;
    const { dialog, trigger, events } = current;
    current = null;
    events.abort();
    dialog.querySelectorAll('img').forEach(img => img.removeAttribute('src'));
    dialog.close();
    dialog.remove();
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
  }

  function open({ items = [], index = 0, onFavorite, onEdit } = {}) {
    close();
    const images = items.map(({ id, url, label, favorite }, i) => ({
      id, url: imageUrl(url), label: label || `图片 ${i + 1}`, favorite: !!favorite,
    }));
    const count = images.length;
    const dialog = element('dialog', 'dialog');
    dialog.setAttribute('aria-label', '图片选片');
    const events = new AbortController();
    const { signal } = events;
    current = { dialog, events, trigger: document.activeElement };
    function button(parent, name, text, action, title = text) {
      const node = element('button', name, text);
      node.type = 'button';
      node.title = title;
      node.setAttribute('aria-label', title);
      node.addEventListener('click', action, { signal });
      parent.append(node);
      return node;
    }

    const head = element('div', 'head');
    const position = element('strong', 'position', '选片');
    position.setAttribute('aria-live', 'polite');
    head.append(position);
    const toggle = button(head, 'toggle', '左右对比', toggleMode);
    toggle.hidden = count < 2;
    const favorite = button(head, 'favorite', '收藏', () => {
      const item = images[selected[active]];
      item.favorite = !item.favorite;
      render();
      onFavorite(item.id, item.favorite);
    });
    favorite.hidden = !count || typeof onFavorite !== 'function';
    const edit = button(head, 'edit', '编辑', () => {
      const { id } = images[selected[active]];
      close();
      onEdit(id);
    });
    edit.hidden = !count || typeof onEdit !== 'function';
    button(head, 'close', '×', close, '关闭').autofocus = true;
    const stage = element('div', 'stage');
    dialog.append(head, stage);
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); }, { signal });
    dialog.addEventListener('close', close, { signal });
    dialog.addEventListener('click', event => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close();
    }, { signal });
    document.body.append(dialog);
    dialog.showModal();
    if (!count) {
      stage.append(element('p', 'message', '暂无可查看的图片'));
      return;
    }

    const first = Number.isInteger(index) && index >= 0 && index < count ? index : 0;
    const selected = [first, (first + 1) % count];
    let comparing = false;
    let active = 0;
    let scale = 1, x = 0, y = 0, drag = null;
    const panes = ['左', '右'].map((side, i) => {
      const pane = button(stage, 'pane', '', () => activate(i), `选择${side}图`);
      const caption = element('span', 'caption');
      const media = element('span', 'media');
      pane.append(caption, media);
      pane.addEventListener('pointerdown', event => {
        if (!event.isPrimary || event.button !== 0) return;
        activate(i);
        if (scale === 1) return;
        pane.setPointerCapture(event.pointerId);
        drag = { id: event.pointerId, left: event.clientX - x, top: event.clientY - y };
      }, { signal });
      pane.addEventListener('pointermove', event => {
        if (drag?.id !== event.pointerId) return;
        x = event.clientX - drag.left;
        y = event.clientY - drag.top;
        transform(scale);
      }, { signal });
      pane.addEventListener('lostpointercapture', () => { drag = null; }, { signal });
      return { pane, media, caption, side, shown: -1 };
    });
    stage.addEventListener('wheel', event => {
      event.preventDefault();
      transform(scale + (event.deltaY < 0 ? .25 : -.25));
    }, { passive: false, signal });
    const tools = element('div', 'tools');
    button(tools, 'prev', '‹', () => step(-1), '上一张 (←)').hidden = count < 2;
    const minus = button(tools, 'minus', '−', () => transform(scale - .25), '缩小');
    const reset = button(tools, 'reset', '', () => transform(1), '重置缩放和位置 (0)');
    const plus = button(tools, 'plus', '+', () => transform(scale + .25), '放大');
    button(tools, 'next', '›', () => step(1), '下一张 (→)').hidden = count < 2;
    const strip = element('div', 'strip');
    strip.hidden = count < 2;
    const thumbs = images.map((item, i) => {
      const thumb = button(strip, 'thumb', '', () => select(i), `${i + 1} · ${item.label}`);
      if (item.url && count > 1) {
        const img = element('img', 'thumbnail');
        img.alt = String(i + 1);
        img.loading = 'lazy';
        img.src = item.url;
        thumb.append(img);
      } else thumb.textContent = String(i + 1);
      return thumb;
    });
    dialog.append(tools, strip);

    function transform(next) {
      scale = Math.max(1, Math.min(6, next));
      const { media } = panes[0];
      const limit = size => size * (scale - 1) / 2;
      const clamp = (value, max) => Math.max(-max, Math.min(max, value));
      x = clamp(x, limit(media.clientWidth));
      y = clamp(y, limit(media.clientHeight));
      for (const pane of panes) pane.media.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
      reset.textContent = `${scale * 100}%`;
      minus.disabled = scale === 1;
      plus.disabled = scale === 6;
      stage.classList.toggle('is-zoomed', scale > 1);
    }

    function activate(i) {
      if (i === active) return;
      active = i;
      render();
    }
    function toggleMode() {
      if (count < 2) return;
      comparing = !comparing;
      if (active === 1) selected.reverse();
      active = 0;
      drag = null;
      render();
      transform(1);
    }
    function select(i) {
      if (selected[1 - active] === i) selected.reverse();
      else selected[active] = i;
      render();
    }
    function step(delta) {
      select((selected[active] + delta + count) % count);
    }

    function show(pane, i) {
      if (pane.shown === i) return;
      pane.shown = i;
      pane.media.firstElementChild?.removeAttribute('src');
      pane.media.replaceChildren();
      pane.status?.remove();
      if (i === -1) return;
      const item = images[i];
      // Each request owns its own status node, detached on the next selection.
      const status = element('span', 'message', item.url ? '加载中…' : '图片加载失败');
      pane.status = status;
      pane.pane.append(status);
      if (!item.url) return;
      const img = element('img', 'image');
      img.alt = item.label;
      img.draggable = false;
      img.addEventListener('load', () => status.remove(), { once: true });
      img.addEventListener('error', () => {
        img.remove();
        status.textContent = '图片加载失败';
      }, { once: true });
      pane.media.append(img);
      img.src = item.url;
    }

    function render() {
      const i = selected[active];
      position.textContent = `${i + 1} / ${count}`;
      toggle.setAttribute('aria-pressed', String(comparing));
      favorite.setAttribute('aria-pressed', String(images[i].favorite));
      favorite.textContent = images[i].favorite ? '已收藏' : '收藏';
      panes.forEach((pane, side) => {
        pane.pane.hidden = side === 1 && !comparing;
        if (pane.pane.hidden) {
          show(pane, -1);
          return;
        }
        const item = images[selected[side]];
        pane.caption.textContent = `${comparing ? pane.side + ' · ' : ''}${item.label}`;
        pane.pane.setAttribute('aria-pressed', String(comparing && side === active));
        show(pane, selected[side]);
      });
      thumbs.forEach((thumb, n) => {
        thumb.setAttribute('aria-pressed', String(n === i));
        thumb.classList.toggle('is-peer', comparing && n === selected[1 - active]);
        thumb.classList.toggle('is-favorite', images[n].favorite);
      });
      if (count > 1) thumbs[i].scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }

    dialog.addEventListener('keydown', event => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      switch (event.key) {
        case 'ArrowLeft': step(-1); break;
        case 'ArrowRight': step(1); break;
        case '+': case '=': transform(scale + .25); break;
        case '-': transform(scale - .25); break;
        case '0': transform(1); break;
        default: return;
      }
      event.preventDefault();
    }, { signal });
    render();
    transform(1);
  }

  window.StudioCompare = { open, close };
})();
