const SVG = 'http://www.w3.org/2000/svg';

function h(tag, className, text) {
    const element = document.createElement(tag);
    if (className) {
        element.className = className;
    }
    if (text !== undefined) {
        element.textContent = text;
    }

    return element;
}

// The code is built from the module matrix with DOM calls, which keeps the page free of inline markup.
function codeElement(text) {
    const code = qrcode(0, 'M');
    code.addData(text);
    code.make();
    const count = code.getModuleCount();
    let path = '';
    for (let row = 0; row < count; row += 1) {
        for (let column = 0; column < count; column += 1) {
            if (code.isDark(row, column)) {
                path += `M${column} ${row}h1v1h-1z`;
            }
        }
    }
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', `0 0 ${count} ${count}`);
    svg.setAttribute('shape-rendering', 'crispEdges');
    const modules = document.createElementNS(SVG, 'path');
    modules.setAttribute('d', path);
    modules.setAttribute('fill', '#001141');
    svg.append(modules);

    return svg;
}

function codeCard(url, label) {
    const card = h('div', 'code');
    card.append(codeElement(url), h('span', 'label', label), h('span', 'address', url));

    return card;
}

function sheet({ title, description, codes, steps, note }) {
    const page = h('section', 'sheet');
    const header = h('header');
    header.append(h('div', 'kicker', 'Foto Challenge'), h('h1', '', title), h('p', 'description', description));

    const area = h('div', codes.length > 1 ? 'codes pair' : 'codes');
    area.append(...codes.map((entry) => codeCard(entry.url, entry.label)));

    const footer = h('footer');
    const list = h('ol');
    list.append(...steps.map((step) => h('li', '', step)));
    footer.append(list, h('p', '', note));

    page.append(header, area, footer);

    return page;
}

async function build() {
    const response = await fetch('/api/config');
    const { categories, limits } = await response.json();
    const origin = window.location.origin;
    const note = `Pro Challenge hast du ${limits.maxVotes} Stimmen. Das Foto mit den meisten Stimmen gewinnt einen Preis.`;
    const sheets = document.getElementById('sheets');

    for (const category of categories) {
        sheets.append(
            sheet({
                title: category.title,
                description: category.description,
                codes: [{ url: `${origin}/#/upload/${category.id}`, label: 'Foto hochladen' }],
                steps: ['QR-Code scannen', 'Foto auswählen und hochladen', 'Fotos ansehen und abstimmen'],
                note
            })
        );
    }

    sheets.append(
        sheet({
            title: 'Alle Fotos und Ranking',
            description: 'Schau dir die Fotos aller Challenges an, stimme ab und verfolge das Ranking.',
            codes: [
                { url: `${origin}/#/`, label: 'Alle Challenges' },
                { url: `${origin}/#/ranking`, label: 'Ranking' }
            ],
            steps: ['QR-Code scannen', 'Challenge wählen', 'Für deine Favoriten abstimmen'],
            note
        })
    );
}

document.getElementById('print').addEventListener('click', () => window.print());
build().catch(() => {
    document.getElementById('sheets').append(h('p', '', 'Die Challenges konnten nicht geladen werden.'));
});
