'use strict';

/**
 * Resultado de contas em tempo real.
 *
 * Ao digitar uma conta (ex.: `2 + 2`, `(10 + 5) * 3 / 4`, `sqrt(16) + 2^3`), uma dica
 * fantasma com o resultado (`= 4`) aparece ao lado do cursor. A dica NÃO faz parte do
 * documento: não é escrita no texto, não é salva, não é impressa nem copiada.
 *
 * O cálculo usa um interpretador próprio (descida recursiva); nunca `eval` nem `Function`.
 *
 * Suporta: + - * / ^ (ou **) % (resto ou porcentagem), × ÷ x, parênteses, multiplicação
 * implícita antes de "(", decimais com vírgula ou ponto, milhar com ponto (1.000,50),
 * constantes pi e e, e as funções sqrt/raiz, cbrt, abs, sin, cos, tan, asin, acos, atan
 * (radianos), log (base 10), log2, ln, exp, round, floor, ceil.
 */
(function (global) {
    const MAX_LENGTH = 200; // só olha o final da linha: barato e limita o custo no pior caso
    const MAX_DEPTH = 40;

    const CONSTANTS = { pi: Math.PI, 'π': Math.PI, e: Math.E };
    const FUNCTIONS = {
        sqrt: Math.sqrt,
        raiz: Math.sqrt,
        cbrt: Math.cbrt,
        abs: Math.abs,
        sin: Math.sin,
        cos: Math.cos,
        tan: Math.tan,
        asin: Math.asin,
        acos: Math.acos,
        atan: Math.atan,
        log: Math.log10,
        log2: Math.log2,
        ln: Math.log,
        exp: Math.exp,
        round: Math.round,
        floor: Math.floor,
        ceil: Math.ceil
    };

    const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

    /* ---------- tokenizador ---------- */

    const NUMBER_RE = /^(?:[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?(?!\d)|\d+(?:[.,]\d+)?|[.,]\d+)/;
    const THOUSANDS_RE = /^[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?$/;

    function tokenize(source) {
        const tokens = [];
        let i = 0;

        while (i < source.length) {
            const rest = source.slice(i);
            const ch = rest[0];

            if (/\s/.test(ch)) {
                i++;
                continue;
            }

            const num = rest.match(NUMBER_RE);
            if (num) {
                const raw = num[0];
                const normalized = THOUSANDS_RE.test(raw) ? raw.replace(/\./g, '').replace(',', '.') : raw.replace(',', '.');
                tokens.push({ t: 'num', v: Number(normalized) });
                i += raw.length;
                continue;
            }

            if (rest.startsWith('**')) {
                tokens.push({ t: 'op', v: '^' });
                i += 2;
                continue;
            }
            if ('+-*/^%'.includes(ch)) {
                tokens.push({ t: 'op', v: ch });
                i++;
                continue;
            }
            if (ch === '×') {
                tokens.push({ t: 'op', v: '*' });
                i++;
                continue;
            }
            if (ch === '÷') {
                tokens.push({ t: 'op', v: '/' });
                i++;
                continue;
            }
            if (ch === '(' || ch === ')') {
                tokens.push({ t: ch });
                i++;
                continue;
            }

            if (/^log2\s*\(/i.test(rest)) {
                tokens.push({ t: 'id', v: 'log2' });
                i += 4;
                continue;
            }

            const letters = rest.match(/^\p{L}+/u);
            if (letters) {
                const word = letters[0].toLowerCase();
                if (word === 'x') {
                    tokens.push({ t: 'op', v: '*' }); // "3 x 4"
                } else if (has(CONSTANTS, word) || has(FUNCTIONS, word)) {
                    tokens.push({ t: 'id', v: word });
                } else {
                    throw new Error('token');
                }
                i += letters[0].length;
                continue;
            }

            throw new Error('token');
        }
        return tokens;
    }

    /* ---------- interpretador ---------- */

    function evaluateTokens(tokens) {
        let pos = 0;
        let usesOperation = false; // evita mostrar resultado para "2024" ou "(5)"

        const peek = () => tokens[pos];
        const isOp = (tok, ...values) => tok && tok.t === 'op' && values.includes(tok.v);
        const startsOperand = tok =>
            Boolean(tok) && (tok.t === 'num' || tok.t === '(' || (tok.t === 'id' && (has(FUNCTIONS, tok.v) || has(CONSTANTS, tok.v))));

        function expression(depth) {
            let left = term(depth);
            while (isOp(peek(), '+', '-')) {
                const op = tokens[pos++].v;
                usesOperation = true;
                let right = term(depth);
                // "50 + 10%" = 50 + 10% de 50
                if (right.pct) right = { v: left.v * right.v };
                left = { v: op === '+' ? left.v + right.v : left.v - right.v };
            }
            return left;
        }

        function term(depth) {
            let left = unary(depth);
            for (;;) {
                const tok = peek();
                if (isOp(tok, '*', '/', '%')) {
                    pos++;
                    usesOperation = true;
                    const right = unary(depth);
                    if (tok.v === '*') left = { v: left.v * right.v };
                    else if (tok.v === '/') left = { v: left.v / right.v };
                    else left = { v: left.v % right.v };
                } else if (tok && tok.t === '(') {
                    usesOperation = true; // multiplicação implícita: 2(3+4)
                    left = { v: left.v * unary(depth).v };
                } else {
                    return left;
                }
            }
        }

        function unary(depth) {
            if (depth > MAX_DEPTH) throw new Error('depth');
            const tok = peek();
            if (isOp(tok, '-')) {
                pos++;
                return { v: -unary(depth + 1).v };
            }
            if (isOp(tok, '+')) {
                pos++;
                return unary(depth + 1);
            }
            return power(depth);
        }

        function power(depth) {
            const base = postfix(depth);
            if (isOp(peek(), '^')) {
                pos++;
                usesOperation = true;
                const exponent = unary(depth + 1); // associa à direita: 2^3^2 = 2^9
                return { v: Math.pow(base.v, exponent.v) };
            }
            return base;
        }

        function postfix(depth) {
            let value = primary(depth);
            // "%" seguido de operando é resto (10 % 3); caso contrário é porcentagem.
            while (isOp(peek(), '%') && !startsOperand(tokens[pos + 1])) {
                pos++;
                value = { v: value.v / 100, pct: true };
            }
            return value;
        }

        function primary(depth) {
            const tok = tokens[pos++];
            if (!tok) throw new Error('end');

            if (tok.t === 'num') return { v: tok.v };

            if (tok.t === '(') {
                if (depth > MAX_DEPTH) throw new Error('depth');
                const inner = expression(depth + 1);
                if (!peek() || peek().t !== ')') throw new Error('paren');
                pos++;
                return { v: inner.v };
            }

            if (tok.t === 'id') {
                if (has(CONSTANTS, tok.v)) return { v: CONSTANTS[tok.v] };

                if (!peek() || peek().t !== '(') throw new Error('func');
                pos++;
                const arg = expression(depth + 1);
                if (!peek() || peek().t !== ')') throw new Error('paren');
                pos++;
                usesOperation = true;
                return { v: FUNCTIONS[tok.v](arg.v) };
            }

            throw new Error('syntax');
        }

        const result = expression(0);
        if (pos !== tokens.length) throw new Error('trailing');
        return usesOperation ? result.v : null;
    }

    /** Calcula a expressão inteira ou devolve null (inválida, sem operação ou não finita). */
    function evaluate(source) {
        try {
            const value = evaluateTokens(tokenize(String(source)));
            return typeof value === 'number' && Number.isFinite(value) ? value : null;
        } catch {
            return null;
        }
    }

    /* ---------- formatação ---------- */

    function formatResult(n) {
        let rounded = Number(n.toPrecision(12)); // 0.1 + 0.2 -> 0.3
        if (rounded === 0) rounded = 0; // evita "-0"
        const abs = Math.abs(rounded);

        if (abs !== 0 && (abs >= 1e15 || abs < 1e-6)) {
            return rounded.toExponential(6).replace(/\.?0+e/, 'e').replace('.', ',');
        }
        return new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 10 }).format(rounded);
    }

    /* ---------- localizar a conta no fim da linha ---------- */

    const START_RE = /[\d(+\-.,\p{L}]/u;
    const BOUNDARY_RE = /[\s=:;,(\[{]/;
    const LOOKS_LIKE_DATE_OR_PHONE_RE = /^\d+(?:[\/.\-]\d+){2,}$/;

    /**
     * Recebe o texto da linha até o cursor. Procura a MAIOR conta que termina no cursor.
     * Retorna { expression, value, display, hadEquals } ou null.
     */
    function findExpression(lineBeforeCaret) {
        let text = String(lineBeforeCaret || '').replace(/ /g, ' ').replace(/−/g, '-');
        text = text.slice(-MAX_LENGTH).replace(/\s+$/, '');

        let hadEquals = false;
        if (text.endsWith('=')) {
            hadEquals = true;
            text = text.slice(0, -1).replace(/\s+$/, '');
        }
        if (!text) return null;

        for (let i = 0; i < text.length; i++) {
            if (!START_RE.test(text[i])) continue;
            if (i > 0 && !BOUNDARY_RE.test(text[i - 1])) continue; // não começa no meio de palavra/número/URL

            const candidate = text.slice(i);
            if (!/\s/.test(candidate) && LOOKS_LIKE_DATE_OR_PHONE_RE.test(candidate)) continue; // 10/12/2026

            const value = evaluate(candidate);
            if (value !== null) {
                return { expression: candidate, value, display: formatResult(value), hadEquals };
            }
        }
        return null;
    }

    const api = Object.freeze({ evaluate, findExpression, formatResult });
    global.KakoMath = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;

    /* =========================
       INTERFACE: dica fantasma
    ========================= */

    if (typeof document === 'undefined') return;

    const BLOCK_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, div, td, th, figcaption';

    function init() {
        const flow = document.getElementById('doc-flow');
        if (!flow) return;

        const hint = document.createElement('div');
        hint.id = 'math-hint';
        hint.className = 'math-hint no-print';
        hint.setAttribute('aria-hidden', 'true');
        document.body.appendChild(hint);

        let frame = 0;

        const hide = () => hint.classList.remove('visible');

        /** Texto da linha atual, do começo dela até o cursor. */
        function textBeforeCaret(range) {
            const container = range.startContainer;
            if (container === flow) return '';

            const element = container.nodeType === Node.TEXT_NODE ? container.parentElement : container;
            let block = element?.closest(BLOCK_SELECTOR);
            if (!block || block === flow || !flow.contains(block)) {
                block = container;
                while (block.parentNode && block.parentNode !== flow) block = block.parentNode;
            }

            const r = document.createRange();
            if (block.nodeType === Node.TEXT_NODE) {
                r.setStart(block, 0);
            } else {
                r.selectNodeContents(block);
            }
            r.setEnd(container, range.startOffset);

            const lines = r.toString().split('\n');
            return lines[lines.length - 1];
        }

        /** Retângulo (em coordenadas da janela) do ponto onde o cursor está. */
        function caretRect(range) {
            const { startContainer: node, startOffset: offset } = range;

            if (node.nodeType === Node.TEXT_NODE && offset > 0) {
                const prev = document.createRange();
                prev.setStart(node, offset - 1);
                prev.setEnd(node, offset);
                const rects = prev.getClientRects();
                if (rects.length) {
                    const last = rects[rects.length - 1];
                    return { left: last.right, top: last.top, bottom: last.bottom };
                }
            }

            const rects = range.getClientRects();
            if (rects.length) return rects[rects.length - 1];

            const box = range.getBoundingClientRect();
            return box && (box.width || box.height) ? box : null;
        }

        function place(rect) {
            const style = getComputedStyle(flow);
            hint.style.fontSize = style.fontSize;
            hint.style.fontFamily = style.fontFamily;
            hint.style.lineHeight = `${Math.max(rect.bottom - rect.top, 1)}px`;

            hint.classList.add('visible');
            const width = hint.offsetWidth;
            const margin = 8;

            let left = rect.left + 6;
            let top = rect.top;
            if (left + width > window.innerWidth - margin) {
                // Sem espaço ao lado: vai para baixo da linha.
                top = rect.bottom + 2;
                left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
            }

            hint.style.left = `${Math.round(left)}px`;
            hint.style.top = `${Math.round(top)}px`;
        }

        function update() {
            const selection = window.getSelection();
            if (document.activeElement !== flow || !selection || !selection.rangeCount || !selection.isCollapsed) {
                hide();
                return;
            }

            const range = selection.getRangeAt(0);
            if (!flow.contains(range.startContainer)) {
                hide();
                return;
            }

            const found = findExpression(textBeforeCaret(range));
            const rect = found && caretRect(range);
            if (!found || !rect || rect.bottom < 0 || rect.top > window.innerHeight) {
                hide();
                return;
            }

            hint.textContent = found.hadEquals ? found.display : `= ${found.display}`;
            place(rect);
        }

        const schedule = () => {
            if (frame) return;
            frame = requestAnimationFrame(() => {
                frame = 0;
                update();
            });
        };

        flow.addEventListener('input', schedule);
        flow.addEventListener('keyup', schedule);
        flow.addEventListener('click', schedule);
        flow.addEventListener('focus', schedule);
        flow.addEventListener('blur', hide);
        document.addEventListener('selectionchange', schedule);
        window.addEventListener('scroll', schedule, { passive: true, capture: true });
        window.addEventListener('resize', schedule, { passive: true });
        window.visualViewport?.addEventListener('resize', schedule);
        window.visualViewport?.addEventListener('scroll', schedule);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})(typeof window !== 'undefined' ? window : globalThis);
