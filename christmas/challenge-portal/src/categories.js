export const CATEGORIES = [
    {
        id: 'team',
        title: 'Bestes Weihnachtsteamfoto',
        description: 'Kreativstes Team-Selfie',
        captionRequired: false
    },
    {
        id: 'sweater',
        title: 'Ugliest Christmas Sweater',
        description: 'Lustigster Weihnachtspullover',
        captionRequired: false
    },
    {
        id: 'oneibm',
        title: 'OneIBM Foto',
        description: 'Mache ein Foto mit Kollegen aus Technology, Consulting, R&D und FutureNow',
        captionRequired: false
    },
    {
        id: 'food',
        title: 'Foto mit Essen oder Drinks',
        description: 'Mache ein Foto mit deinem Lieblingsessen oder Getränk vom Abend',
        captionRequired: false
    },
    {
        id: 'ai',
        title: 'KI trifft Weihnachten',
        description: 'Mit Copilot oder Bildgenerator erstelltes Weihnachtsbild mit kurzer Story',
        captionRequired: true
    }
];

export function getCategory(id) {
    return CATEGORIES.find((category) => category.id === id) ?? null;
}
