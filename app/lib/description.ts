// 從文章 Markdown 內文產生 meta description：去掉標記、標題與換行，在句尾截斷。
// 原本直接取內文前 200 字，會帶出 "## " 標題與換行，並斷在句子中間。
export function makeDescription(content: string, locale: string = 'zh-TW'): string {
    const isEn = locale === 'en';
    const max = isEn ? 155 : 110;

    const text = String(content || '')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/^\s*\[TOC\]\s*$/gim, ' ')
        .replace(/^\s{0,3}#{1,6}\s.*$/gm, ' ')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/<[^>]+>/g, ' ')
        .replace(/^\s*>\s?/gm, '')
        .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '')
        .replace(/[*_`~]+/g, '')
        .replace(/\s+/g, ' ')
        .trim();

    if (text.length <= max) return text;

    const cut = text.slice(0, max);
    const ends = isEn ? /[.!?](?=\s|$)/g : /[。！？]/g;
    let last = -1;
    let m: RegExpExecArray | null;
    while ((m = ends.exec(cut)) !== null) last = m.index;
    if (last >= max * 0.5) return cut.slice(0, last + 1);

    const soft = isEn ? cut.replace(/\s+\S*$/, '') : cut;
    return soft.replace(/[，、；：,;:\s]+$/, '') + '…';
}
