'use strict';

/**
 * Utilitários compartilhados (script clássico, carregado antes dos demais).
 * Expõe `window.Kako` com: chaves de storage, helpers de URL/HTML, avatar,
 * sanitização de HTML e toasts.
 */
(function (global) {
    const STORAGE_KEYS = Object.freeze({
        doc: 'cales_documento_html',
        docs: 'cales_documentos_salvos',
        docsDeleted: 'cales_documentos_removidos',
        activeDocId: 'cales_documento_ativo_id',
        vocab: 'cales_vocabulario',
        counters: 'cales_contadores',
        autocap: 'cales_autocap',
        autolink: 'cales_autolink',
        fontSize: 'cales_font_size',
        theme: 'cales_theme',
        updatesCache: 'cales_updates_txt_cache',
        avatarPrefix: 'cales_avatar_',
        syncOwner: 'cales_sync_owner'
    });

    const DEFAULT_AVATAR = 'https://i.postimg.cc/Kj7ntTW0/Picsart-26-12-09-01-53-36-447.jpg';

    /* ---------- storage seguro ---------- */

    const storage = {
        get(key, fallback = null) {
            try {
                const value = localStorage.getItem(key);
                return value === null ? fallback : value;
            } catch {
                return fallback;
            }
        },
        set(key, value) {
            try {
                localStorage.setItem(key, value);
                return true;
            } catch (err) {
                console.warn('[Kako] Falha ao gravar no storage:', key, err?.name);
                return false;
            }
        },
        remove(key) {
            try {
                localStorage.removeItem(key);
            } catch {
                /* ignora */
            }
        },
        getJSON(key, fallback) {
            try {
                const raw = localStorage.getItem(key);
                return raw === null ? fallback : JSON.parse(raw);
            } catch {
                return fallback;
            }
        },
        setJSON(key, value) {
            return storage.set(key, JSON.stringify(value));
        }
    };

    /* ---------- texto / URL ---------- */

    function escapeHtml(value) {
        return String(value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    /** Remove caracteres de controle/espaço que os navegadores ignoram em URLs (ex.: "java\nscript:"). */
    function normalizeUrl(url) {
        return String(url ?? '').replace(/[\u0000- \u007f-\u009f]/g, '');
    }

    /** Aceita apenas http(s), mailto, tel, data:image/audio e caminhos relativos. Retorna a URL limpa ou ''. */
    function safeUrl(url, { allowData = true } = {}) {
        const clean = normalizeUrl(url);
        if (!clean) return '';
        if (/^(?:https?:\/\/|mailto:|tel:)/i.test(clean)) return clean;
        // data: só para mídia embutida (img/audio); nunca em links clicáveis.
        if (allowData && /^(?:data:image\/[a-z0-9.+-]+[;,]|data:audio\/[a-z0-9.+-]+[;,])/i.test(clean)) {
            return clean;
        }
        const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(clean);
        if (!hasScheme && !clean.startsWith('//')) return clean;
        return '';
    }

    function isSafeUrl(url) {
        return safeUrl(url) !== '';
    }

    function isHttpUrl(url) {
        try {
            const parsed = new URL(String(url).trim());
            return parsed.protocol === 'https:' || parsed.protocol === 'http:';
        } catch {
            return false;
        }
    }

    /* ---------- avatar (local ao aparelho) ---------- */

    /** Avatar remoto só via HTTPS (evita conteúdo misto e requisições sem criptografia). */
    function isHttpsUrl(url) {
        try {
            return new URL(String(url).trim()).protocol === 'https:';
        } catch {
            return false;
        }
    }

    function isValidAvatar(src) {
        return typeof src === 'string' && src.length <= 200000 && (isHttpsUrl(src) || /^data:image\/(?:jpeg|png|webp|gif);base64,/i.test(src));
    }

    function getAvatar(uid) {
        if (!uid) return DEFAULT_AVATAR;
        const saved = storage.get(STORAGE_KEYS.avatarPrefix + uid);
        return isValidAvatar(saved) ? saved : DEFAULT_AVATAR;
    }

    function setAvatar(uid, src) {
        if (!uid) return;
        if (!src || src === DEFAULT_AVATAR || !isValidAvatar(src)) {
            storage.remove(STORAGE_KEYS.avatarPrefix + uid);
        } else {
            storage.set(STORAGE_KEYS.avatarPrefix + uid, src);
        }
    }

    /**
     * Apaga do aparelho os dados que pertencem a uma conta (documentos, fila de
     * remoções, documento em edição e avatar). Usado ao sair/excluir a conta para
     * que outra pessoa que use o mesmo aparelho não veja nem envie esses dados.
     */
    function clearAccountLocalData(uid) {
        [
            STORAGE_KEYS.doc,
            STORAGE_KEYS.docs,
            STORAGE_KEYS.docsDeleted,
            STORAGE_KEYS.activeDocId,
            STORAGE_KEYS.syncOwner
        ].forEach(key => storage.remove(key));
        if (uid) storage.remove(STORAGE_KEYS.avatarPrefix + uid);
    }

    /* ---------- funções gerais ---------- */

    function debounce(fn, wait = 300) {
        let timer = null;
        const debounced = (...args) => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                timer = null;
                fn(...args);
            }, wait);
        };
        debounced.flush = (...args) => {
            if (timer === null) return;
            clearTimeout(timer);
            timer = null;
            fn(...args);
        };
        debounced.cancel = () => {
            clearTimeout(timer);
            timer = null;
        };
        return debounced;
    }

    const pad2 = n => String(n).padStart(2, '0');

    function showToast(message, { error = false, duration = 2600 } = {}) {
        if (!document.body || !message) return;
        let host = document.getElementById('kako-toast');
        if (!host) {
            host = document.createElement('div');
            host.id = 'kako-toast';
            host.className = 'kako-toast no-print';
            host.setAttribute('role', 'status');
            host.setAttribute('aria-live', 'polite');
            document.body.appendChild(host);
        }
        host.textContent = message;
        host.classList.toggle('error', error);
        host.classList.add('visible');
        clearTimeout(showToast.timer);
        showToast.timer = setTimeout(() => host.classList.remove('visible'), duration);
    }

    /* ---------- sanitização de HTML (allowlist) ---------- */

    const ALLOWED_TAGS = {
        P: [], BR: [], HR: [],
        H1: [], H2: [], H3: [], H4: [], H5: [], H6: [],
        UL: [], LI: [],
        STRONG: [], B: [], EM: [], I: [], U: [], DEL: [], S: [],
        SPAN: ['class'], DIV: ['class'],
        A: ['href', 'class'],
        IMG: ['src', 'alt'],
        VIDEO: ['src', 'controls'],
        AUDIO: ['src', 'controls'],
        FIGURE: [], FIGCAPTION: [],
        TABLE: [], THEAD: [], TBODY: [], TR: [], TH: [], TD: []
    };
    const DROP_WITH_CONTENT = new Set([
        'SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'TEMPLATE', 'NOSCRIPT',
        'SVG', 'MATH', 'FORM', 'INPUT', 'BUTTON', 'TEXTAREA', 'SELECT', 'BASE'
    ]);
    const ALLOWED_CLASSES = new Set([
        'code-inline', 'aviso-box', 'aviso-titulo', 'aviso-texto', 'media-link', 'highlight'
    ]);
    const URL_ATTRS = new Set(['href', 'src']);

    function sanitizeHtml(html) {
        const parsed = new DOMParser().parseFromString(`<body>${String(html ?? '')}</body>`, 'text/html');
        const out = document.createElement('div');

        const walk = (source, target) => {
            source.childNodes.forEach(child => {
                if (child.nodeType === Node.TEXT_NODE) {
                    target.appendChild(document.createTextNode(child.textContent));
                    return;
                }
                if (child.nodeType !== Node.ELEMENT_NODE) return;

                const tag = child.tagName.toUpperCase();
                if (DROP_WITH_CONTENT.has(tag)) return;

                const allowedAttrs = ALLOWED_TAGS[tag];
                if (!allowedAttrs) {
                    walk(child, target); // tag desconhecida: mantém só o conteúdo
                    return;
                }

                const clean = document.createElement(tag.toLowerCase());
                allowedAttrs.forEach(attr => {
                    if (!child.hasAttribute(attr)) return;
                    const value = child.getAttribute(attr);
                    if (URL_ATTRS.has(attr)) {
                        const safe = safeUrl(value, { allowData: attr !== 'href' });
                        if (safe) clean.setAttribute(attr, safe);
                    } else if (attr === 'class') {
                        const kept = value.split(/\s+/).filter(c => ALLOWED_CLASSES.has(c));
                        if (kept.length) clean.className = kept.join(' ');
                    } else if (attr === 'controls') {
                        clean.setAttribute('controls', '');
                    } else {
                        clean.setAttribute(attr, value);
                    }
                });

                if (tag === 'A') {
                    clean.setAttribute('target', '_blank');
                    clean.setAttribute('rel', 'noopener noreferrer');
                }
                if (tag === 'IMG') {
                    clean.setAttribute('loading', 'lazy');
                    clean.setAttribute('referrerpolicy', 'no-referrer');
                }

                if (tag !== 'BR' && tag !== 'HR' && tag !== 'IMG') walk(child, clean);
                target.appendChild(clean);
            });
        };

        walk(parsed.body, out);
        return out.innerHTML;
    }

    global.Kako = Object.freeze({
        STORAGE_KEYS,
        DEFAULT_AVATAR,
        storage,
        escapeHtml,
        safeUrl,
        isSafeUrl,
        isHttpUrl,
        isHttpsUrl,
        isValidAvatar,
        getAvatar,
        setAvatar,
        clearAccountLocalData,
        debounce,
        pad2,
        showToast,
        sanitizeHtml
    });
})(window);
