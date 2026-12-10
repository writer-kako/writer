'use strict';

/**
 * Editor: ciclo de edição, formatação ao sair do foco / Enter, histórico,
 * barra de formatação e configurações locais.
 */

const { STORAGE_KEYS } = Kako;
const DOC_STORAGE_KEY = STORAGE_KEYS.doc;

const HISTORY_LIMIT = 50;
const DEFAULT_FONT_SIZE = 16;
const MAX_PASTE_LENGTH = 200000;

let docHistory = [];
let docRedoStack = [];
let toggleBoldActive = false;
let isHandlingEnter = false;

function getFlowElement() {
    return document.getElementById('doc-flow');
}

/* =========================
   CONFIGURAÇÕES
========================= */

function getEditorFontSize() {
    const raw = Number(Kako.storage.get(STORAGE_KEYS.fontSize));
    return Number.isFinite(raw) && raw >= 1 && raw <= 72 ? raw : DEFAULT_FONT_SIZE;
}

function applyEditorFontSize() {
    document.documentElement.style.setProperty('--editor-font-size', `${getEditorFontSize()}px`);
}

function setEditorFontSize(size) {
    const num = Number(size);
    if (!Number.isFinite(num) || num < 1 || num > 72) return false;
    Kako.storage.set(STORAGE_KEYS.fontSize, String(num));
    applyEditorFontSize();
    return true;
}

const SETTING_KEYS = { autocap: STORAGE_KEYS.autocap, autolink: STORAGE_KEYS.autolink };

function getSetting(name) {
    return name in SETTING_KEYS && Kako.storage.get(SETTING_KEYS[name]) === 'true';
}

function setSetting(name, state) {
    if (name in SETTING_KEYS) Kako.storage.set(SETTING_KEYS[name], String(state === 'on'));
}

function resetEditorSettings() {
    [
        STORAGE_KEYS.vocab,
        STORAGE_KEYS.counters,
        STORAGE_KEYS.autocap,
        STORAGE_KEYS.autolink,
        STORAGE_KEYS.fontSize
    ].forEach(key => Kako.storage.remove(key));
    setThemePreference('auto');
    applyEditorFontSize();
}

function getStore(type) {
    const key = type === 'word' ? STORAGE_KEYS.vocab : STORAGE_KEYS.counters;
    const data = Kako.storage.getJSON(key, {});
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

function saveStore(type, store) {
    Kako.storage.setJSON(type === 'word' ? STORAGE_KEYS.vocab : STORAGE_KEYS.counters, store);
}

const getVocabulary = () => getStore('word');
const getCounters = () => getStore('counter');

/* =========================
   HTML <-> TEXTO CORRIDO
========================= */

function cleanTextForMarkdown(str) {
    return String(str || '').replace(/\u00a0/g, ' ');
}

function wrapInline(inner, marker) {
    const re = new RegExp(`^${marker.replace(/[*~_]/g, '\\$&')}|${marker.replace(/[*~_]/g, '\\$&')}$`, 'g');
    const clean = inner.replace(re, '');
    return clean ? `${marker}${clean}${marker}` : '';
}

function tableToRaw(table) {
    const headers = Array.from(table.querySelectorAll('thead th, tr:first-child th'));
    if (!headers.length) return '';

    const bodyRows = Array.from(table.querySelectorAll('tbody tr'));
    const columns = headers.map((th, index) => {
        const cells = bodyRows.map(row => {
            const cell = row.children[index];
            return cell ? Array.from(cell.childNodes).map(nodeToRawText).join('').replace(/\s*\n\s*/g, ' ').trim() : '';
        });
        const title = Array.from(th.childNodes).map(nodeToRawText).join('').trim();
        return `${title}: ${cells.join('/')}`;
    });

    return `tab ${columns.join(' | ')}`;
}

function nodeToRawText(node) {
    if (!node) return '';
    if (node.nodeType === Node.TEXT_NODE) return cleanTextForMarkdown(node.textContent);
    if (node.nodeType !== Node.ELEMENT_NODE) return '';

    const tag = node.tagName.toLowerCase();
    const innerRaw = Array.from(node.childNodes).map(nodeToRawText).join('');

    switch (tag) {
        case 'br':
            return '\n';
        case 'hr':
            return '\n---\n';
        case 'strong':
        case 'b':
            return wrapInline(innerRaw, '**');
        case 'em':
        case 'i':
            return wrapInline(innerRaw, '*');
        case 'del':
        case 's':
            return wrapInline(innerRaw, '~');
        case 'u':
            return wrapInline(innerRaw, '__');
        case 'li': {
            const item = innerRaw.replace(/^>\s+/, '').trim();
            return item ? `> ${item}` : '';
        }
        case 'ul':
            return Array.from(node.children).map(nodeToRawText).filter(Boolean).join('\n');
        case 'table':
            return tableToRaw(node);
        case 'figure': {
            const media = node.querySelector('img, video, audio');
            const caption = node.querySelector('figcaption')?.textContent.trim();
            const src = media?.getAttribute('src') || '';
            return src ? `@${src}${caption ? ` | ${caption}` : ''}` : '';
        }
        case 'img':
        case 'video':
        case 'audio':
            return `@${node.getAttribute('src') || ''}`;
        case 'a':
            if (node.classList.contains('media-link')) {
                const href = node.getAttribute('href') || '';
                const label = node.textContent.trim();
                return `@${href}${label && label !== href ? ` | ${label}` : ''}`;
            }
            return innerRaw;
        default:
            break;
    }

    if (tag === 'span' && node.classList.contains('code-inline')) {
        const code = cleanTextForMarkdown(node.textContent).replace(/^`|`$/g, '');
        return code ? `\`${code}\`` : '';
    }
    if (/^h[1-6]$/.test(tag)) {
        const heading = innerRaw.replace(/^#{1,6}\s+/, '').trim();
        return heading ? `${'#'.repeat(Number(tag[1]))} ${heading}` : '';
    }
    if (node.classList.contains('aviso-box')) {
        const body = node.querySelector('.aviso-texto');
        const text = body ? Array.from(body.childNodes).map(nodeToRawText).join('').trim() : '';
        return text ? `-! ${text} !-` : '';
    }

    return innerRaw;
}

function htmlToCales(html) {
    const temp = document.createElement('div');
    temp.innerHTML = Kako.sanitizeHtml(html);

    return Array.from(temp.childNodes)
        .map(child => ({ raw: nodeToRawText(child), isRule: child.tagName?.toLowerCase() === 'hr' }))
        .filter(({ raw, isRule }) => raw.trim() || isRule)
        .map(({ raw }) => raw)
        .join('\n\n');
}

function extractRawLinesFromFlow(flow) {
    const lines = [];

    flow.childNodes.forEach(node => {
        if (node.nodeType === Node.TEXT_NODE) {
            cleanTextForMarkdown(node.textContent).split('\n').forEach(part => lines.push(part));
            return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return;

        const tag = node.tagName.toLowerCase();
        if (tag === 'ul') {
            Array.from(node.children).forEach(li => lines.push(nodeToRawText(li)));
        } else if (tag === 'hr') {
            lines.push('---');
        } else {
            nodeToRawText(node).split('\n').forEach(part => lines.push(part));
        }
    });

    return lines.join('\n');
}

/** Remove tags de formatação que não têm mais a sintaxe correspondente no texto. */
function stripFormattingTagsIfPlain(container) {
    container.querySelectorAll('strong, b, em, i, u, del, s, span.code-inline').forEach(el => {
        const text = el.textContent || '';
        if (!/(\*\*|\*|__|~|`)/.test(text)) el.replaceWith(document.createTextNode(text));
    });
}

function fallbackRenderText(container, rawText) {
    const lines = String(rawText || '').replace(/\r\n?/g, '\n').split('\n').filter(line => line.trim());
    container.replaceChildren(
        ...lines.map(line => {
            const p = document.createElement('p');
            p.innerHTML = Kako.escapeHtml(line)
                .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
                .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, (_, pre, inner) => `${pre}<em>${inner}</em>`)
                .replace(/__(.+?)__/g, '<u>$1</u>')
                .replace(/~(.+?)~/g, '<del>$1</del>');
            return p;
        })
    );
}

function formatFlowNow(flow, syncList = false) {
    if (!flow) return;
    stripFormattingTagsIfPlain(flow);
    const rawText = extractRawLinesFromFlow(flow);

    if (typeof interpretarDocumentoCorrido === 'function') {
        interpretarDocumentoCorrido(flow, rawText);
    } else {
        fallbackRenderText(flow, rawText);
    }
    autoSave(syncList);
}

/* =========================
   CURSOR / SELEÇÃO
========================= */

function placeCaretAtStart(element) {
    if (!element) return;
    element.focus({ preventScroll: true });
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.setStart(element, 0);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
}

/** Garante que existe um cursor dentro do editor; senão, posiciona no final. */
function ensureSelectionInFlow(flow) {
    const sel = window.getSelection();
    if (!sel) return null;

    if (sel.rangeCount && flow.contains(sel.getRangeAt(0).commonAncestorContainer)) return sel;

    if (!flow.lastChild) {
        const p = document.createElement('p');
        flow.appendChild(p);
    }
    const range = document.createRange();
    range.selectNodeContents(flow.lastChild);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
    return sel;
}

function insertTextOrWrap(prefix, suffix = '') {
    const flow = getFlowElement();
    if (!flow) return;
    flow.focus({ preventScroll: true });

    const sel = ensureSelectionInFlow(flow);
    if (!sel) return;

    const range = sel.getRangeAt(0);
    const selectedText = range.toString();

    range.deleteContents();
    const textNode = document.createTextNode(`${prefix}${selectedText}${suffix}`);
    range.insertNode(textNode);

    const caret = document.createRange();
    if (selectedText) {
        caret.setStartAfter(textNode);
    } else {
        caret.setStart(textNode, prefix.length);
    }
    caret.collapse(true);
    sel.removeAllRanges();
    sel.addRange(caret);

    schedulePersist();
}

function insertPlainText(text) {
    const flow = getFlowElement();
    const sel = flow && ensureSelectionInFlow(flow);
    if (!sel) return;

    const range = sel.getRangeAt(0);
    range.deleteContents();
    const textNode = document.createTextNode(text);
    range.insertNode(textNode);
    range.setStartAfter(textNode);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);

    schedulePersist();
}

/** Se o cursor está logo antes de `marker`, pula-o (usado para "sair" do negrito). */
function skipMarkerAfterCaret(marker) {
    const sel = window.getSelection();
    if (!sel?.rangeCount || !sel.isCollapsed) return false;

    const { startContainer, startOffset } = sel.getRangeAt(0);
    if (startContainer.nodeType !== Node.TEXT_NODE) return false;
    if (!startContainer.textContent.startsWith(marker, startOffset)) return false;

    const range = document.createRange();
    range.setStart(startContainer, startOffset + marker.length);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    return true;
}

/* =========================
   ENTER
========================= */

function triggerEnterParagraph(flow) {
    if (!flow || isHandlingEnter) return;
    isHandlingEnter = true;

    try {
        formatFlowNow(flow, false);

        const lastChild = flow.lastElementChild;
        const newP = document.createElement('p');
        newP.appendChild(document.createElement('br'));

        if (lastChild?.tagName.toLowerCase() === 'ul') {
            const lastLi = lastChild.lastElementChild;
            if (lastLi && !lastLi.textContent.trim()) {
                // Enter em item vazio encerra a lista.
                lastLi.remove();
                if (!lastChild.children.length) lastChild.remove();
                flow.appendChild(newP);
                placeCaretAtStart(newP);
            } else {
                const nextLi = document.createElement('li');
                nextLi.appendChild(document.createElement('br'));
                lastChild.appendChild(nextLi);
                placeCaretAtStart(nextLi);
            }
        } else {
            flow.appendChild(newP);
            placeCaretAtStart(newP);
        }
        autoSave(false);
    } finally {
        setTimeout(() => {
            isHandlingEnter = false;
        }, 30);
    }
}

/* =========================
   HISTÓRICO / PERSISTÊNCIA
========================= */

function persistDocument() {
    const flow = getFlowElement();
    if (flow) Kako.storage.set(DOC_STORAGE_KEY, flow.innerHTML);
}

const schedulePersist = Kako.debounce(persistDocument, 400);

function saveHistoryState() {
    const flow = getFlowElement();
    if (!flow) return;
    const html = flow.innerHTML;
    if (docHistory[docHistory.length - 1] === html) return;

    docHistory.push(html);
    if (docHistory.length > HISTORY_LIMIT) docHistory.shift();
    docRedoStack = [];
}

function resetHistory() {
    docHistory = [];
    docRedoStack = [];
    saveHistoryState();
}

function undo() {
    const flow = getFlowElement();
    if (!flow || docHistory.length <= 1) return false;

    docRedoStack.push(docHistory.pop());
    const previous = docHistory[docHistory.length - 1] || '';
    flow.innerHTML = previous;
    Kako.storage.set(DOC_STORAGE_KEY, previous);
    return true;
}

function redo() {
    const flow = getFlowElement();
    if (!flow || !docRedoStack.length) return false;

    const next = docRedoStack.pop();
    docHistory.push(next);
    flow.innerHTML = next;
    Kako.storage.set(DOC_STORAGE_KEY, next);
    return true;
}

function autoSave(syncList = false) {
    const flow = getFlowElement();
    if (!flow) return;

    schedulePersist.cancel();
    persistDocument();
    saveHistoryState();

    if (syncList && typeof window.sincronizarDocumentoAtualNaLista === 'function') {
        window.sincronizarDocumentoAtualNaLista(flow.innerHTML, false);
    }
}

/** Substitui o conteúdo do editor (sempre sanitizando o HTML recebido). */
function restoreDocument(html) {
    const flow = getFlowElement();
    if (!flow) return;

    const safeHtml = Kako.sanitizeHtml(html || '');
    flow.innerHTML = safeHtml;
    Kako.storage.set(DOC_STORAGE_KEY, safeHtml);
    resetHistory();
}

/* =========================
   BARRA DE FORMATAÇÃO
========================= */

function handleToolbarAction(btn) {
    const fmt = btn.dataset.fmt;
    const prefixAttr = btn.dataset.mdPrefix;

    if (prefixAttr !== undefined) {
        insertTextOrWrap(prefixAttr, btn.dataset.mdSuffix ?? prefixAttr);
        return;
    }

    switch (fmt) {
        case 'bold':
            insertTextOrWrap('**', '**');
            break;
        case 'italic':
            insertTextOrWrap('*', '*');
            break;
        case 'underline':
            insertTextOrWrap('__', '__');
            break;
        case 'strike':
            insertTextOrWrap('~', '~');
            break;
        case 'toggle-bold':
            toggleBoldActive = !toggleBoldActive;
            btn.setAttribute('aria-pressed', String(toggleBoldActive));
            btn.classList.toggle('active', toggleBoldActive);
            if (toggleBoldActive) {
                insertTextOrWrap('**', '**'); // digite entre os marcadores
            } else {
                skipMarkerAfterCaret('**'); // toque de novo para sair do negrito
            }
            break;
        default:
            break;
    }
}

/** Mantém a barra acima do teclado virtual (iOS/Android). */
function bindKeyboardAwareToolbar() {
    const toolbar = document.getElementById('format-toolbar');
    const viewport = window.visualViewport;
    if (!toolbar || !viewport) return;

    const update = () => {
        const offset = window.innerHeight - viewport.height - viewport.offsetTop;
        toolbar.style.transform = offset > 1 ? `translateY(${-offset}px)` : '';
    };
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    update();
}

/* =========================
   INICIALIZAÇÃO
========================= */

function bindEditorEvents() {
    applyEditorFontSize();

    const flow = getFlowElement();
    if (!flow) return;

    flow.setAttribute('contenteditable', 'true');

    const savedHtml = Kako.storage.get(DOC_STORAGE_KEY);
    if (savedHtml && savedHtml.trim()) {
        flow.innerHTML = Kako.sanitizeHtml(savedHtml);
    } else if (!flow.innerHTML.trim()) {
        const initialP = document.createElement('p');
        initialP.appendChild(document.createElement('br'));
        flow.appendChild(initialP);
    }
    saveHistoryState();

    flow.addEventListener('input', schedulePersist);

    flow.addEventListener('beforeinput', e => {
        if (e.inputType === 'insertParagraph') {
            e.preventDefault();
            triggerEnterParagraph(flow);
        }
    });

    flow.addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
            e.preventDefault();
            triggerEnterParagraph(flow);
        }
    });

    // Cola sempre como texto puro: o modelo do editor é texto corrido.
    flow.addEventListener('paste', e => {
        e.preventDefault();
        const text = e.clipboardData?.getData('text/plain');
        if (text) insertPlainText(text.slice(0, MAX_PASTE_LENGTH).replace(/\r\n?/g, '\n'));
    });

    flow.addEventListener('focusout', e => {
        if (e.relatedTarget?.closest?.('#format-toolbar')) return;
        setTimeout(() => {
            if (document.activeElement !== flow) formatFlowNow(flow, true);
        }, 0);
    });

    document.querySelectorAll('#format-toolbar [data-fmt], [data-md-prefix]').forEach(btn => {
        btn.addEventListener('pointerdown', e => e.preventDefault()); // não rouba o foco do editor
        btn.addEventListener('mousedown', e => e.preventDefault());
        btn.addEventListener('click', () => handleToolbarAction(btn));
    });

    bindKeyboardAwareToolbar();

    // No celular, o app pode ser encerrado sem aviso: grava ao esconder a página.
    window.addEventListener('pagehide', () => schedulePersist.flush());
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') schedulePersist.flush();
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindEditorEvents);
} else {
    bindEditorEvents();
}
