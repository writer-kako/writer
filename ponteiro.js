'use strict';

/** Ponteiro customizado: círculo que segue o mouse (desktop) ou o toque (mobile). */
(function () {
    const finePointerQuery = window.matchMedia('(hover: hover) and (pointer: fine)');

    function createCursorElement() {
        const existing = document.getElementById('cales-custom-cursor');
        if (existing) return existing;

        const el = document.createElement('div');
        el.id = 'cales-custom-cursor';
        el.className = 'custom-cursor no-print';
        el.setAttribute('aria-hidden', 'true');
        document.body.appendChild(el);
        return el;
    }

    function init() {
        if (!document.body) return;

        const cursor = createCursorElement();
        const isFine = finePointerQuery.matches;
        const acceptedTypes = isFine ? ['mouse'] : ['touch', 'pen'];
        const accepts = e => !e.pointerType || acceptedTypes.includes(e.pointerType);

        let frame = null;
        let pending = null;

        const render = () => {
            frame = null;
            if (!pending) return;
            const { x, y, pressing } = pending;
            cursor.style.setProperty('--cx', `${x}px`);
            cursor.style.setProperty('--cy', `${y}px`);
            cursor.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%) scale(${pressing ? 0.75 : 1})`;
            cursor.classList.add('visible');
            cursor.classList.toggle('pressing', pressing);
        };

        const move = (e, pressing) => {
            pending = { x: e.clientX, y: e.clientY, pressing };
            if (frame === null) frame = requestAnimationFrame(render);
        };

        const hide = () => {
            pending = null;
            cursor.classList.remove('visible', 'pressing');
        };

        if (isFine) document.body.classList.add('custom-cursor-desktop');

        const passive = { passive: true };

        window.addEventListener('pointermove', e => {
            if (!accepts(e)) return;
            if (isFine) {
                move(e, (e.buttons & 1) === 1);
            } else if (cursor.classList.contains('visible')) {
                move(e, true); // no toque, só segue enquanto o dedo está na tela
            }
        }, passive);

        window.addEventListener('pointerdown', e => accepts(e) && move(e, true), passive);

        window.addEventListener('pointerup', e => {
            if (!accepts(e)) return;
            if (isFine) {
                move(e, false);
            } else {
                hide();
            }
        }, passive);

        window.addEventListener('pointercancel', e => accepts(e) && hide(), passive);
        window.addEventListener('blur', hide);
        document.addEventListener('mouseleave', hide);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
