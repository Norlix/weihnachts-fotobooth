/*
 * Kiosk lock for the Christmas photo booth.
 *
 * While the lock is on, the booth offers no way out. Admin shortcut, context menu, text selection, dragging, pinch zoom,
 * the browser shortcuts a page is allowed to intercept, the back button and every link that leaves the booth are
 * disabled. The server holds back the pages behind them as well, see KioskLockService.
 *
 * The operator unlocks the booth with the password of the login. A hidden trigger opens the password dialog, either
 * Ctrl+Shift+L or five quick taps into the top left corner. After the unlock a small panel shows the remaining time and
 * offers to lock again right away or to allow closing the browser.
 */

/* globals config csrf environment */

const API_URL = `${environment.publicFolders.api}/kioskLock.php`;
const BASE_PATH = environment.publicFolders.api.replace(/\/api\/?$/, '');
const GUARDED_AREAS = ['admin', 'login', 'gallery', 'slideshow', 'chroma', 'manual', 'faq', 'welcome'];
const CORNER_SIZE_PX = 90;
const CORNER_TAPS = 5;
const CORNER_WINDOW_MS = 3000;
const STATUS_REFRESH_MS = 30000;

const TEXTS = {
    de: {
        title: 'Fotobooth entsperren',
        password: 'Passwort',
        unlock: 'Entsperren',
        cancel: 'Abbrechen',
        invalid: 'Das Passwort ist falsch.',
        throttled: 'Zu viele Versuche. Bitte in einigen Minuten erneut versuchen.',
        failed: 'Die Verbindung zur Fotobooth ist fehlgeschlagen.',
        unlockedFor: 'Entsperrt, noch',
        lockNow: 'Jetzt sperren',
        release: 'Beenden erlauben',
        released: 'Der Browser darf jetzt geschlossen werden.'
    },
    en: {
        title: 'Unlock the photo booth',
        password: 'Password',
        unlock: 'Unlock',
        cancel: 'Cancel',
        invalid: 'The password is wrong.',
        throttled: 'Too many attempts. Please try again in a few minutes.',
        failed: 'Could not reach the photo booth.',
        unlockedFor: 'Unlocked, remaining',
        lockNow: 'Lock now',
        release: 'Allow closing',
        released: 'The browser may be closed now.'
    }
};

const text = TEXTS[typeof config !== 'undefined' && config.ui?.language === 'de' ? 'de' : 'en'];
const nativeOpen = window.open;
let locked = true;
let dialog = null;
const corner = [];

// Shortcuts of the browser that a page may intercept and that open tools or leave the booth.
function isBlockedKey(event) {
    const key = event.key.toLowerCase();
    if (key === 'f11' || key === 'f12') {
        return true;
    }
    if (event.altKey && (key === 'arrowleft' || key === 'arrowright' || key === 'home')) {
        return true;
    }
    if (event.ctrlKey || event.metaKey) {
        if (event.shiftKey && ['i', 'j', 'c'].includes(key)) {
            return true;
        }
        return ['s', 'p', 'u', 'o', 'l', 'd', 'w', 't', 'n', 'h', 'j', 'tab', 'pageup', 'pagedown'].includes(key);
    }

    return false;
}

function leavesTheBooth(link) {
    let target;
    try {
        target = new URL(link.href, window.location.href);
    } catch {
        return true;
    }
    if (target.origin !== window.location.origin) {
        return true;
    }
    const relative = target.pathname.slice(BASE_PATH.length).replace(/^\/+/, '');

    return GUARDED_AREAS.includes(relative.split('/')[0]);
}

async function request(action, fields = {}) {
    const body = new FormData();
    body.set('action', action);
    body.set(csrf.key, csrf.token);
    for (const [name, value] of Object.entries(fields)) {
        body.set(name, value);
    }
    const response = await fetch(API_URL, { method: 'POST', body, credentials: 'same-origin' });

    return { ok: response.ok, data: await response.json().catch(() => ({})) };
}

async function fetchStatus() {
    const response = await fetch(`${API_URL}?action=status`, { credentials: 'same-origin', cache: 'no-store' });

    return response.json();
}

function element(tag, className, content) {
    const node = document.createElement(tag);
    if (className) {
        node.className = className;
    }
    if (content !== undefined) {
        node.textContent = content;
    }

    return node;
}

function openDialog() {
    if (dialog !== null) {
        return;
    }
    const form = element('form', 'ck-form');
    const input = element('input', 'ck-input');
    input.type = 'password';
    input.autocomplete = 'off';
    input.required = true;
    input.setAttribute('aria-label', text.password);
    input.placeholder = text.password;
    const message = element('p', 'ck-message');
    message.setAttribute('role', 'alert');
    const submit = element('button', 'ck-button ck-button--primary', text.unlock);
    submit.type = 'submit';
    const cancel = element('button', 'ck-button', text.cancel);
    cancel.type = 'button';
    form.append(element('h2', 'ck-title', text.title), input, message, element('div', 'ck-actions', ''));
    form.querySelector('.ck-actions').append(submit, cancel);

    dialog = element('dialog', 'ck-dialog');
    dialog.append(form);
    const close = () => {
        dialog.close();
        dialog.remove();
        dialog = null;
    };
    cancel.addEventListener('click', close);
    dialog.addEventListener('cancel', close);
    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        submit.disabled = true;
        message.textContent = '';
        try {
            const result = await request('unlock', { password: input.value });
            if (result.ok) {
                window.location.reload();
                return;
            }
            message.textContent = result.data.error === 'throttled' ? text.throttled : text.invalid;
        } catch {
            message.textContent = text.failed;
        }
        input.value = '';
        submit.disabled = false;
        input.focus();
    });

    document.body.append(dialog);
    dialog.showModal();
    input.focus();
}

function engage() {
    locked = true;
    document.documentElement.classList.add('ck-locked');
    window.open = () => null;
}

function disengage() {
    locked = false;
    document.documentElement.classList.remove('ck-locked');
    window.open = nativeOpen;
}

function installHandlers() {
    const stop = (event) => {
        if (locked) {
            event.preventDefault();
        }
    };
    for (const type of ['contextmenu', 'dragstart', 'selectstart', 'gesturestart']) {
        document.addEventListener(type, stop, true);
    }

    document.addEventListener(
        'click',
        (event) => {
            const link = event.target.closest?.('a[href]');
            if (locked && link && leavesTheBooth(link)) {
                event.preventDefault();
                event.stopPropagation();
            }
        },
        true
    );

    document.addEventListener(
        'keydown',
        (event) => {
            if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'l') {
                event.preventDefault();
                event.stopPropagation();
                if (locked) {
                    openDialog();
                }
                return;
            }
            if (locked && isBlockedKey(event)) {
                event.preventDefault();
                event.stopImmediatePropagation();
            }
        },
        true
    );

    document.addEventListener(
        'pointerdown',
        (event) => {
            if (!locked || event.clientX > CORNER_SIZE_PX || event.clientY > CORNER_SIZE_PX) {
                return;
            }
            const now = Date.now();
            corner.push(now);
            while (corner.length > 0 && now - corner[0] > CORNER_WINDOW_MS) {
                corner.shift();
            }
            if (corner.length >= CORNER_TAPS) {
                corner.length = 0;
                openDialog();
            }
        },
        true
    );

    // The back button would leave the booth, so a new entry replaces every step back.
    window.history.pushState({ kiosk: true }, '', window.location.href);
    window.addEventListener('popstate', () => {
        if (locked) {
            window.history.pushState({ kiosk: true }, '', window.location.href);
        }
    });
}

function showPanel(status) {
    const panel = element('div', 'ck-panel');
    const time = element('span', 'ck-time');
    const lockNow = element('button', 'ck-button', text.lockNow);
    lockNow.type = 'button';
    const release = element('button', 'ck-button', text.release);
    release.type = 'button';
    panel.append(time, lockNow, release);
    document.body.append(panel);

    let remaining = status.remaining;
    const render = () => {
        const minutes = Math.floor(Math.max(0, remaining) / 60);
        const seconds = String(Math.max(0, remaining) % 60).padStart(2, '0');
        time.textContent = `${text.unlockedFor} ${minutes}:${seconds}`;
    };
    render();
    setInterval(() => {
        remaining -= 1;
        render();
        if (remaining <= 0) {
            window.location.reload();
        }
    }, 1000);
    setInterval(() => {
        fetchStatus()
            .then((current) => {
                if (!current.unlocked) {
                    window.location.reload();
                }
                remaining = current.remaining;
            })
            .catch(() => {});
    }, STATUS_REFRESH_MS);

    lockNow.addEventListener('click', async () => {
        await request('lock');
        window.location.reload();
    });
    release.addEventListener('click', async () => {
        const result = await request('release');
        release.textContent = result.ok ? text.released : text.failed;
        release.disabled = true;
    });
}

async function start() {
    // The lock is engaged right away and only lifted once the server confirms the unlock, so the booth is never open
    // while the status is on its way.
    engage();
    installHandlers();
    try {
        const status = await fetchStatus();
        if (!status.enabled) {
            disengage();
        } else if (status.unlocked) {
            disengage();
            showPanel(status);
        }
    } catch {
        // Without an answer the booth stays locked.
    }
}

start();
