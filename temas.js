'use strict';

/**
 * Temas. Carregado no <head> para evitar "flash" de tema errado.
 * O atributo data-theme sempre contém o tema efetivo (no modo "auto",
 * resolve para light/dark conforme o sistema); a preferência fica em
 * data-theme-pref.
 */
// Anti-clickjacking: se a página estiver dentro de um iframe de outro site, não mostra nada.
// (A defesa completa é o cabeçalho `Content-Security-Policy: frame-ancestors 'none'` no servidor.)
try {
    if (window.top !== window.self) document.documentElement.style.display = 'none';
} catch {
    document.documentElement.style.display = 'none';
}

const THEME_STORAGE_KEY = 'cales_theme';

const AVAILABLE_THEMES = Object.freeze([
    'light', 'dark', 'dracula', 'parchment', 'forest', 'midnight', 'mono', 'bordo',
    'lavender', 'vanilla', 'ocean', 'rose', 'sakura', 'coffee', 'obsidian', 'cobalt',
    'sage', 'sunset', 'copper', 'slate'
]);

const LIGHT_THEMES = new Set(['light', 'parchment', 'mono', 'lavender', 'vanilla', 'rose', 'sakura', 'sage']);

function getThemePreference() {
    try {
        const saved = localStorage.getItem(THEME_STORAGE_KEY);
        if (saved && AVAILABLE_THEMES.includes(saved)) return saved;
    } catch {
        /* storage indisponível */
    }
    return 'auto';
}

function setThemePreference(mode) {
    try {
        if (mode === 'auto') {
            localStorage.removeItem(THEME_STORAGE_KEY);
        } else if (AVAILABLE_THEMES.includes(mode)) {
            localStorage.setItem(THEME_STORAGE_KEY, mode);
        } else {
            return false;
        }
    } catch {
        /* segue apenas com o tema da sessão */
    }
    syncBrowserTheme(mode);
    return true;
}

function resolveTheme(pref) {
    if (pref !== 'auto') return pref;
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function syncBrowserTheme(forcedPref) {
    const pref = typeof forcedPref === 'string' ? forcedPref : getThemePreference();
    const theme = resolveTheme(pref);
    const root = document.documentElement;

    root.dataset.theme = theme;
    root.dataset.themePref = pref;
    root.style.colorScheme = LIGHT_THEMES.has(theme) ? 'light' : 'dark';
}

syncBrowserTheme();
window.matchMedia?.('(prefers-color-scheme: dark)')?.addEventListener?.('change', () => {
    if (getThemePreference() === 'auto') syncBrowserTheme();
});
