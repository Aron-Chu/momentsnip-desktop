'use strict';
// The parts of the motion that need a measurement. The rest is motion.css.
(() => {
  const calm = () => matchMedia('(prefers-reduced-motion:reduce)').matches;
  const css = getComputedStyle(document.documentElement);
  const spring = () => css.getPropertyValue('--ms-spring').trim() || 'ease-out';

  // A sheet comes from the control that opened it, so each dialog is told where that was.
  addEventListener('click', event => {
    const control = event.target.closest?.('button,[role=button]');
    if (!control || calm()) return;
    const box = control.getBoundingClientRect(), across = innerWidth, down = innerHeight;
    if (!box.width) return;
    const at = {
      '--dx':Math.round(box.left + box.width / 2 - across / 2) + 'px', '--dy':Math.round(box.top + box.height / 2 - down / 2) + 'px',
      '--it':Math.max(0, box.top) + 'px', '--il':Math.max(0, box.left) + 'px',
      '--ir':Math.max(0, across - box.right) + 'px', '--ib':Math.max(0, down - box.bottom) + 'px',
    };
    for (const sheet of document.querySelectorAll('dialog:not([open])')) for (const name in at) sheet.style.setProperty(name, at[name]);
  }, true);

  window.motion = {
    calm,
    // Cards glide from where they were to where they are. `from` and `to` are {x, y, w}.
    // Added on top of any glide still running, so a second change bends the path instead of restarting it.
    glide(el, from, to) {
      const x = from.x - to.x, y = from.y - to.y, size = from.w / to.w;
      if (calm() || Math.abs(x) + Math.abs(y) < 1 && Math.abs(size - 1) < .01) return;
      const timing = {duration:460, easing:spring()};
      el.animate([{translate:`${x}px ${y}px`}, {translate:'0 0'}], {...timing, composite:'add'});
      if (Math.abs(size - 1) >= .01) el.animate([{scale:size, transformOrigin:'0 0'}, {scale:1, transformOrigin:'0 0'}], {duration:320, easing:css.getPropertyValue('--ms-settle').trim() || 'ease-out'});
    },
    appear(el, order = 0) {
      if (calm()) return;
      el.animate([{opacity:0, scale:.94}, {opacity:1, scale:1}], {duration:360, delay:Math.min(order, 14) * 18, easing:css.getPropertyValue('--ms-settle').trim() || 'ease-out', fill:'backwards'});
    },
  };
})();
