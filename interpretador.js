'use strict';

/**
 * Interpretador da sintaxe "Calês": transforma texto corrido em blocos HTML.
 * Depende de: utils.js (Kako) e, em tempo de execução, de script.js
 * (getSetting, setSetting, getStore, saveStore, undo, redo, setEditorFontSize...).
 */

/* =========================
   EMOJIS
========================= */

const emojiMap = Object.create(null);

async function loadEmojiMap() {
    try {
        const res = await fetch('emojis.json');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        Object.entries(data).forEach(([name, emoji]) => {
            if (typeof emoji === 'string') emojiMap[name.toLowerCase()] = emoji;
        });
    } catch (err) {
        console.warn('[Kako] emojis.json indisponível:', err.message);
    }
}

/* =========================
   FORMATAÇÃO EM LINHA
========================= */

function applyAutoCap(text) {
    return text.replace(
        /(^\s*|[.!?]\s+)(\p{Ll})/gu,
        (_, separator, letter) => separator + letter.toUpperCase()
    );
}

const AUTOLINK_RE = /https?:\/\/(?:(?!&(?:lt|gt|quot|#39);)[^\s<])+/g;

function splitTrailingPunctuation(url) {
    const match = url.match(/[.,;:!?)\]]+$/);
    if (!match) return { url, trail: '' };
    return { url: url.slice(0, -match[0].length), trail: match[0] };
}

/** Converte a sintaxe inline em HTML seguro (todo o texto é escapado antes). */
const MAX_FORMAT_LENGTH = 20000; // evita travar o navegador com regex em linhas gigantes

function parseFormatting(text) {
    if (!text) return '';
    if (String(text).length > MAX_FORMAT_LENGTH) return Kako.escapeHtml(String(text).replace(/\u0000/g, ''));

    const stash = [];
    const hold = html => `\u0000${stash.push(html) - 1}\u0000`;
    const autolink = typeof getSetting === 'function' && getSetting('autolink');

    let out = Kako.escapeHtml(String(text).replace(/\u0000/g, ''));

    try {
        if (typeof getSetting === 'function' && getSetting('autocap')) {
            out = applyAutoCap(out);
        }

        out = out.replace(/`([^`]+)`/g, (_, code) => hold(`<span class="code-inline">${code}</span>`));

        if (autolink) {
            out = out.replace(AUTOLINK_RE, match => {
                const { url, trail } = splitTrailingPunctuation(match);
                const href = Kako.safeUrl(url.replace(/&amp;/g, '&'));
                if (!href) return match;
                const anchor = `<a href="${Kako.escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${url}</a>`;
                return hold(anchor) + trail;
            });
        }

        out = out
            .replace(/(^|\s)#([a-zA-Z0-9_-]+)/g, (match, prefix, name) => {
                const emoji = emojiMap[name.toLowerCase()];
                return emoji ? prefix + emoji : match;
            })
            .replace(/__(.+?)__/g, '<u>$1</u>')
            .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
            .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, (_, prefix, inner) => `${prefix}<em>${inner}</em>`)
            .replace(/~(.+?)~/g, '<del>$1</del>');

        out = out.replace(/\u0000(\d+)\u0000/g, (_, i) => stash[Number(i)] ?? '');
    } catch (err) {
        console.error('Erro em parseFormatting:', err);
    }

    return out;
}

/* =========================
   MÚSICAS (!playsong / !stopsong)
========================= */

/** Exemplo: { title: 'Faixa 01', url: 'https://exemplo.com/faixa-01.mp3' } */
const RANDOM_SONGS = [];

let currentSong = null;
let currentAudio = null;
let lastSongIndex = -1;

function pickRandomSongIndex() {
    if (!RANDOM_SONGS.length) return -1;
    if (RANDOM_SONGS.length === 1) return 0;

    let idx = Math.floor(Math.random() * RANDOM_SONGS.length);
    if (idx === lastSongIndex) idx = (idx + 1) % RANDOM_SONGS.length;
    lastSongIndex = idx;
    return idx;
}

function makeParagraph(text) {
    const p = document.createElement('p');
    p.textContent = text;
    return p;
}

function playRandomSong() {
    if (!RANDOM_SONGS.length) return [makeParagraph('Nenhuma música configurada em RANDOM_SONGS ainda.')];

    const idx = pickRandomSongIndex();
    const song = RANDOM_SONGS[idx] || {};
    const title = String(song.title || `Música ${idx + 1}`).trim();
    const url = Kako.safeUrl(song.url);
    if (!url) return [makeParagraph(`URL inválida para "${title}".`)];

    stopCurrentSong();
    currentSong = { title, url };
    currentAudio = new Audio(url);
    currentAudio.play().catch(() => Kako.showToast('O navegador bloqueou a reprodução.', { error: true }));
    currentAudio.addEventListener('ended', () => {
        currentSong = null;
        currentAudio = null;
    });

    return [makeParagraph(`Tocando agora: ${title}`)];
}

function stopCurrentSong() {
    const hadSong = Boolean(currentSong);
    if (currentAudio) {
        currentAudio.pause();
        currentAudio = null;
    }
    currentSong = null;
    return [makeParagraph(hadSong ? 'Reprodução encerrada.' : 'Nenhuma música tocando no momento.')];
}

/* =========================
   UPDATES (.TXT)
========================= */

const UPDATES_FILE_URL = 'updates.txt';
let updatesCacheMemory = null;

async function fetchUpdatesText() {
    if (typeof updatesCacheMemory === 'string') return updatesCacheMemory;

    try {
        const res = await fetch(UPDATES_FILE_URL, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        updatesCacheMemory = text;
        Kako.storage.set(Kako.STORAGE_KEYS.updatesCache, text);
        return text;
    } catch {
        const cached = Kako.storage.get(Kako.STORAGE_KEYS.updatesCache);
        if (typeof cached === 'string') {
            updatesCacheMemory = cached;
            return cached;
        }
        return null;
    }
}

function buildNodesFromRawText(rawText) {
    const wrapper = document.createElement('div');
    interpretarDocumentoCorrido(wrapper, rawText);
    return Array.from(wrapper.childNodes);
}

/** Cria um placeholder que é substituído quando o texto remoto chega. */
function createAsyncPlaceholder(textPromise) {
    const placeholder = makeParagraph('Carregando novidades...');

    Promise.resolve(textPromise)
        .then(rawText => {
            if (!placeholder.isConnected) return;
            if (!rawText || !rawText.trim()) {
                placeholder.textContent = 'Não foi possível carregar updates.txt.';
                return;
            }
            placeholder.replaceWith(...buildNodesFromRawText(rawText));
            if (typeof autoSave === 'function') autoSave(false);
        })
        .catch(() => {
            if (placeholder.isConnected) placeholder.textContent = 'Erro ao ler updates.txt.';
        });

    return placeholder;
}

/* =========================
   AJUDA
========================= */

const HELP_TOPICS = {
    comandos: [
        ['!help', 'Mostra esta ajuda'],
        ['!playsong', 'Toca uma música aleatória da lista'],
        ['!stopsong', 'Para a música atual'],
        ['!log / !whatsnew / !updates / !new', 'Mostra o registro de novidades do updates.txt'],
        ['!save', 'Força salvar no cache e na nuvem (quando há alterações)'],
        ['!json', 'Exporta o documento atual em .json'],
        ['!undo', 'Desfaz a última alteração'],
        ['!redo', 'Refaz uma alteração desfeita'],
        ['!clear', 'Limpa o conteúdo do documento'],
        ['!delete', 'Apaga o documento e as configurações'],
        ['!stats', 'Mostra estatísticas do documento'],
        ['!export / !download', 'Imprime ou salva em PDF']
    ],
    configuracoes: [
        ['!size [1-72]', 'Ajusta o tamanho da fonte do editor em px'],
        ['!autocap on/off', 'Ativa ou desativa maiúsculas automáticas'],
        ['!autolink on/off', 'Ativa ou desativa links automáticos'],
        ['!theme [temas/auto]', 'Troca o tema do documento']
    ],
    data: [
        ['date', 'Insere a data atual'],
        ['date-time', 'Insere data e hora atuais']
    ],
    vocabulario: [
        ['word nome = valor', 'Cria ou altera uma palavra'],
        ['word nome', 'Consulta uma palavra'],
        ['word nome = delete', 'Apaga uma palavra']
    ],
    contadores: [
        ['counter nome = valor', 'Cria ou altera um contador'],
        ['counter nome', 'Consulta um contador'],
        ['counter nome = delete', 'Apaga um contador']
    ],
    sintaxe: [
        ['# Título', 'Cria um título (até ######)'],
        ['**texto**', 'Negrito'],
        ['*texto*', 'Itálico'],
        ['~texto~', 'Riscado'],
        ['__texto__', 'Sublinhado'],
        ['crases ao redor do texto', 'Grifado (código em linha)'],
        ['> item', 'Cria um item de lista'],
        ['---', 'Cria uma linha horizontal'],
        ['-! aviso !-', 'Cria uma caixa de atenção']
    ],
    midia: [
        ['@url', 'Insere uma mídia ou link'],
        ['@url | legenda', 'Insere mídia ou link com legenda']
    ],
    tabelas: [['tab Nome: item/item | Outro: item/item', 'Cria uma tabela']]
};

function getThemeListLabel() {
    const themes = typeof AVAILABLE_THEMES !== 'undefined' ? [...AVAILABLE_THEMES, 'auto'] : ['light', 'dark', 'auto'];
    return themes.join('/');
}

function buildHelpFragment(topic) {
    const key = String(topic || '').trim().toLowerCase();
    const sections = key
        ? Object.entries(HELP_TOPICS).filter(([name]) => name === key)
        : Object.entries(HELP_TOPICS);

    if (!sections.length) {
        return [makeParagraph(`Tópico não encontrado: ${key}. Tópicos: ${Object.keys(HELP_TOPICS).join(', ')}.`)];
    }

    const nodes = [];
    sections.forEach(([title, items]) => {
        const heading = document.createElement('h3');
        heading.textContent = title.charAt(0).toUpperCase() + title.slice(1);
        nodes.push(heading);

        items.forEach(([syntax, description]) => {
            const p = document.createElement('p');
            const code = document.createElement('span');
            code.className = 'code-inline';
            code.textContent = syntax;
            const extra = syntax.startsWith('!theme') ? ` (${getThemeListLabel()})` : '';
            p.append(code, ` · ${description}${extra}`);
            nodes.push(p);
        });
    });

    return nodes;
}

/* =========================
   ESTATÍSTICAS
========================= */

function buildStatsNodes(nodes) {
    const text = nodes.map(n => n.textContent || '').join('\n');
    const trimmed = text.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    const blocks = nodes.filter(n => (n.textContent || '').trim()).length;
    const minutes = words ? Math.max(1, Math.ceil(words / 200)) : 0;

    const rows = [
        ['Palavras', words],
        ['Caracteres', text.length],
        ['Caracteres (sem espaços)', text.replace(/\s/g, '').length],
        ['Blocos', blocks],
        ['Leitura estimada', `${minutes} min`]
    ];

    const heading = document.createElement('h3');
    heading.textContent = 'Estatísticas';

    return [
        heading,
        ...rows.map(([label, value]) => {
            const p = document.createElement('p');
            const strong = document.createElement('strong');
            strong.textContent = label;
            p.append(strong, ` · ${value}`);
            return p;
        })
    ];
}

/* =========================
   CONSTRUTORES DE BLOCO
========================= */

function createHeadingNode(line) {
    const match = line.match(/^(#{1,6})\s+(.+)$/);
    if (!match) return null;

    const heading = document.createElement(`h${match[1].length}`);
    heading.innerHTML = parseFormatting(match[2].trim());
    return heading;
}

function createDateNode(content) {
    if (content !== 'date' && content !== 'date-time') return null;

    const now = new Date();
    const date = [Kako.pad2(now.getDate()), Kako.pad2(now.getMonth() + 1), now.getFullYear()].join('/');
    const time = `${Kako.pad2(now.getHours())}:${Kako.pad2(now.getMinutes())}`;
    return makeParagraph(content === 'date' ? date : `${date} - ${time}`);
}

function createNoticeNode(content) {
    if (!content.startsWith('-!') || !content.endsWith('!-') || content.length < 4) return null;

    const box = document.createElement('div');
    box.className = 'aviso-box';

    const title = document.createElement('div');
    title.className = 'aviso-titulo';
    title.textContent = 'Atenção!';

    const body = document.createElement('div');
    body.className = 'aviso-texto';
    body.innerHTML = parseFormatting(content.slice(2, -2).trim());

    box.append(title, body);
    return box;
}

function createRuleNode(content) {
    return /^-{3,}$/.test(content) ? document.createElement('hr') : null;
}

function createTableNode(content) {
    const match = content.match(/^tab\s+(.+)$/i);
    if (!match) return null;

    const columns = match[1]
        .split('|')
        .map(part => {
            const colon = part.indexOf(':');
            if (colon === -1) return null;
            return {
                title: part.slice(0, colon).trim(),
                cells: part.slice(colon + 1).split('/').map(cell => cell.trim())
            };
        })
        .filter(Boolean);

    if (!columns.length) return null;

    const table = document.createElement('table');
    const thead = table.createTHead();
    const headRow = thead.insertRow();
    columns.forEach(col => {
        const th = document.createElement('th');
        th.innerHTML = parseFormatting(col.title);
        headRow.appendChild(th);
    });

    const tbody = table.createTBody();
    const rowCount = columns.reduce((max, col) => Math.max(max, col.cells.length), 0);
    for (let r = 0; r < rowCount; r++) {
        const row = tbody.insertRow();
        columns.forEach(col => {
            const td = row.insertCell();
            td.innerHTML = parseFormatting(col.cells[r] || '');
        });
    }
    return table;
}

const IMAGE_RE = /\.(?:png|jpe?g|gif|webp|avif|bmp|svg)(?:[?#].*)?$|^data:image\//i;
const VIDEO_RE = /\.(?:mp4|webm|ogv|mov|m4v)(?:[?#].*)?$/i;
const AUDIO_RE = /\.(?:mp3|wav|oga|ogg|m4a|aac|flac)(?:[?#].*)?$|^data:audio\//i;

function createMediaNode(content) {
    if (!content.startsWith('@') || content.length < 2) return null;

    const [urlPart, ...captionParts] = content.slice(1).split('|');
    const rawUrl = urlPart.trim();
    const caption = captionParts.join('|').trim();
    const url = Kako.safeUrl(rawUrl);

    if (!url) return makeParagraph(content);

    let media;
    if (IMAGE_RE.test(url)) {
        media = document.createElement('img');
        media.src = url;
        media.alt = caption;
        media.loading = 'lazy';
        media.referrerPolicy = 'no-referrer';
    } else if (VIDEO_RE.test(url)) {
        media = document.createElement('video');
        media.src = url;
        media.controls = true;
    } else if (AUDIO_RE.test(url)) {
        media = document.createElement('audio');
        media.src = url;
        media.controls = true;
    } else {
        const p = document.createElement('p');
        const a = document.createElement('a');
        a.className = 'media-link';
        a.href = url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = caption || rawUrl;
        p.appendChild(a);
        return p;
    }

    const figure = document.createElement('figure');
    figure.appendChild(media);
    if (caption) {
        const figcaption = document.createElement('figcaption');
        figcaption.textContent = caption;
        figure.appendChild(figcaption);
    }
    return figure;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function handleStoreLine(content, type) {
    const prefix = type === 'word' ? 'word ' : 'counter ';
    if (!content.toLowerCase().startsWith(prefix)) return null;

    const raw = content.slice(prefix.length).trim();
    const store = typeof getStore === 'function' ? getStore(type) : {};
    const has = key => Object.prototype.hasOwnProperty.call(store, key);

    if (raw.includes('=')) {
        const [key, ...rest] = raw.split('=');
        const cleanKey = key.trim();
        const value = rest.join('=').trim();

        if (!cleanKey || !value || FORBIDDEN_KEYS.has(cleanKey)) return { handled: true, nodes: [] };

        if (value.toLowerCase() === 'delete') {
            delete store[cleanKey];
            if (typeof saveStore === 'function') saveStore(type, store);
            return { handled: true, nodes: [] };
        }

        store[cleanKey] = value;
        if (typeof saveStore === 'function') saveStore(type, store);

        const p = document.createElement('p');
        p.innerHTML = parseFormatting(value);
        return { handled: true, nodes: [p] };
    }

    const p = document.createElement('p');
    if (has(raw)) {
        p.innerHTML = parseFormatting(String(store[raw]));
    } else {
        p.textContent = `${type === 'word' ? 'Palavra' : 'Contador'} não encontrado: ${raw}`;
    }
    return { handled: true, nodes: [p] };
}

/* =========================
   COMANDOS (!comando)
========================= */

function parseOnOff(arg) {
    const value = String(arg || '').trim().toLowerCase();
    if (value === 'on' || value === 'off') return value;
    return null;
}

const COMMANDS = {
    help: ({ arg, ctx }) => ctx.nodes.push(...buildHelpFragment(arg)),
    playsong: ({ ctx }) => ctx.nodes.push(...playRandomSong()),
    stopsong: ({ ctx }) => ctx.nodes.push(...stopCurrentSong()),
    log: ({ ctx }) => ctx.nodes.push(createAsyncPlaceholder(fetchUpdatesText())),
    stats: ({ ctx }) => ctx.nodes.push(...buildStatsNodes(ctx.nodes)),

    save: ({ ctx }) =>
        ctx.after(flow => {
            const html = flow.innerHTML;
            if (typeof window.temAlteracaoParaSalvar === 'function' && !window.temAlteracaoParaSalvar(html)) {
                Kako.showToast('Nada novo para salvar.');
                return;
            }
            window.sincronizarDocumentoAtualNaLista?.(html, false);
            Kako.showToast('Documento salvo.');
        }),

    json: ({ ctx }) => ctx.after(flow => window.exportarDocumentoAtualJSON?.(flow.innerHTML)),
    undo: ({ ctx }) => ctx.after(() => !undo() && Kako.showToast('Nada para desfazer.')),
    redo: ({ ctx }) => ctx.after(() => !redo() && Kako.showToast('Nada para refazer.')),
    export: ({ ctx }) => ctx.after(() => window.print()),

    clear: ({ ctx }) => {
        ctx.nodes.length = 0;
        ctx.list = null;
    },

    delete: ({ ctx }) =>
        ctx.after(() => {
            if (!confirm('Apagar este documento e redefinir as configurações do editor?')) return;
            ctx.nodes.length = 0;
            window.apagarDocumentoAtual?.();
            resetEditorSettings();
            Kako.showToast('Documento e configurações apagados.');
        }),

    size: ({ arg }) => {
        const size = Number(String(arg || '').trim());
        if (setEditorFontSize(size)) {
            Kako.showToast(`Fonte: ${size}px`);
        } else {
            Kako.showToast('Use !size com um valor de 1 a 72.', { error: true });
        }
    },

    autocap: ({ arg }) => toggleSettingCommand('autocap', arg, 'Maiúsculas automáticas'),
    autolink: ({ arg }) => toggleSettingCommand('autolink', arg, 'Links automáticos'),

    theme: ({ arg }) => {
        const mode = String(arg || '').trim().toLowerCase();
        if (mode && setThemePreference(mode)) {
            Kako.showToast(`Tema: ${mode}`);
        } else {
            Kako.showToast(`Temas: ${getThemeListLabel()}`, { error: !!mode, duration: 5000 });
        }
    }
};

const COMMAND_ALIASES = {
    whatsnew: 'log',
    updates: 'log',
    new: 'log',
    download: 'export'
};

function toggleSettingCommand(name, arg, label) {
    const state = parseOnOff(arg);
    if (!state) {
        Kako.showToast(`Use !${name} on ou !${name} off.`, { error: true });
        return;
    }
    setSetting(name, state);
    Kako.showToast(`${label}: ${state === 'on' ? 'ativadas' : 'desativadas'}`);
}

function runCommand(content, ctx) {
    const match = content.match(/^!([a-z]+)(?:\s+(.*))?$/i);
    if (!match) return false;

    const name = COMMAND_ALIASES[match[1].toLowerCase()] || match[1].toLowerCase();
    const handler = Object.prototype.hasOwnProperty.call(COMMANDS, name) ? COMMANDS[name] : null;
    if (!handler) return false; // "!importante" etc. continuam sendo texto normal

    ctx.list = null;
    handler({ arg: match[2] || '', ctx });
    return true;
}

/* =========================
   INTERPRETADOR PRINCIPAL
========================= */

/**
 * Lê `rawText` (uma linha por bloco) e substitui o conteúdo de `container`
 * pelos nós HTML equivalentes.
 */
function interpretarDocumentoCorrido(container, rawText) {
    const lines = String(rawText || '').replace(/\r\n?/g, '\n').split('\n');
    const deferred = [];
    const ctx = {
        nodes: [],
        list: null,
        after: fn => deferred.push(fn)
    };

    const push = node => {
        ctx.list = null;
        ctx.nodes.push(node);
    };

    for (const line of lines) {
        const content = line.trim();
        if (!content) continue;

        if (content.startsWith('!') && runCommand(content, ctx)) continue;

        const listMatch = content.match(/^>\s+(.+)$/);
        if (listMatch) {
            if (!ctx.list) {
                ctx.list = document.createElement('ul');
                ctx.nodes.push(ctx.list);
            }
            const li = document.createElement('li');
            li.innerHTML = parseFormatting(listMatch[1].trim());
            ctx.list.appendChild(li);
            continue;
        }

        const heading = createHeadingNode(content);
        if (heading) { push(heading); continue; }

        const rule = createRuleNode(content);
        if (rule) { push(rule); continue; }

        const notice = createNoticeNode(content);
        if (notice) { push(notice); continue; }

        const dateNode = createDateNode(content);
        if (dateNode) { push(dateNode); continue; }

        const table = createTableNode(content);
        if (table) { push(table); continue; }

        const media = createMediaNode(content);
        if (media) { push(media); continue; }

        const store = handleStoreLine(content, 'word') || handleStoreLine(content, 'counter');
        if (store) {
            store.nodes.forEach(push);
            continue;
        }

        const p = document.createElement('p');
        p.innerHTML = parseFormatting(content);
        push(p);
    }

    container.replaceChildren(...ctx.nodes);

    if (deferred.length) {
        // Executa depois da renderização/salvamento em curso (undo, redo, print...).
        setTimeout(() => deferred.forEach(fn => fn(container)), 0);
    }
}

loadEmojiMap();
