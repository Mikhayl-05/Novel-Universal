import type { BgmKey, VfxKey, WorkType } from '../types/novel';

export interface ParsedImportedChapter {
  num: string;
  title: string;
  setting: string;
  feeling?: string;
  isPrologue: boolean;
  isEnding: boolean;
  bgm: BgmKey;
  effect: VfxKey;
  content: string;
}

export type HtmlImportSourceFormat =
  | 'allChapters-script'
  | 'html-sections'
  | 'single-document';

export interface ParsedImportedHtmlNovel {
  title: string;
  subtitle: string;
  authorName: string;
  synopsis: string;
  workType: WorkType;
  defaultBgm: BgmKey;
  sourceFormat: HtmlImportSourceFormat;
  chapters: ParsedImportedChapter[];
}

const VALID_BGM_KEYS: ReadonlySet<BgmKey> = new Set<BgmKey>([
  'default',
  'about_you',
  'somebody',
  'robbers',
  'breathe',
  'watchsleep',
  'kota',
  'cute',
]);

const VALID_VFX_KEYS: ReadonlySet<VfxKey> = new Set<VfxKey>([
  'none',
  'purple_butterfly',
  'pasir_jambu',
  'dust_motes',
  'red_fog',
  'ice_teh',
  'sketch_lines',
  'love_pop',
]);

export function normalizeBgmKey(raw: unknown): BgmKey {
  if (typeof raw !== 'string') return 'default';
  const normalized = raw.trim().toLowerCase() as BgmKey;
  if (VALID_BGM_KEYS.has(normalized)) return normalized;
  return 'default';
}

export function normalizeVfxKey(raw: unknown): VfxKey {
  if (typeof raw !== 'string') return 'none';
  const normalized = raw.trim().toLowerCase() as VfxKey;
  if (VALID_VFX_KEYS.has(normalized)) return normalized;
  return 'none';
}

function decodeBasicEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–');
}

function stripTagsText(html: string): string {
  return decodeBasicEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanFileBaseName(fileName?: string): string {
  if (!fileName) return 'Karya Impor';
  const base = fileName.replace(/\.(html?|xhtml)$/i, '').trim();
  return base || 'Karya Impor';
}

function cleanDocumentTitle(rawTitle: string): string {
  return rawTitle
    .replace(/\s*[—–\-|]\s*(Reader|E-?Book|Novel Reader)\s*$/i, '')
    .trim();
}

function isSafeHrefOrSrc(val: string): boolean {
  const trimmed = val.trim();
  if (!trimmed) return false;
  if (
    /^(https?:|mailto:|tel:|\/|#|audio\/|asset\/|icons\/|data:image\/(png|jpeg|jpg|gif|webp|svg\+xml))/i.test(
      trimmed,
    )
  ) {
    return true;
  }
  return false;
}

const DISALLOWED_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'iframe',
  'object',
  'embed',
  'applet',
  'link',
  'meta',
  'base',
  'form',
  'input',
  'textarea',
  'select',
  'button',
  'svg',
]);

/**
 * Strips dangerous tags/attributes/URLs while keeping narrative HTML classes intact.
 */
export function sanitizeImportedChapterHtml(rawHtml: string): string {
  const input = (rawHtml || '').trim();
  if (!input) return '';

  if (typeof DOMParser !== 'undefined') {
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<body>${input}</body>`, 'text/html');
    const sanitizeNode = (parent: Element) => {
      const children = Array.from(parent.children);
      for (const child of children) {
        const tag = child.tagName.toLowerCase();
        // Allow simple inline <svg> only inside known ending/contact cards? Safer to strip scripts/svg or keep safe HTML.
        // Actually ending chapters use small decorative SVGs in ending-contact-cards, strip only event handlers & dangerous tags:
        if (tag !== 'svg' && DISALLOWED_TAGS.has(tag)) {
          child.remove();
          continue;
        }
        if (tag === 'svg') {
          // Strip scripts or foreignObject inside decorative SVG icons
          child.querySelectorAll('script, foreignObject').forEach((el) => el.remove());
        }

        const attrs = Array.from(child.attributes);
        for (const attr of attrs) {
          const name = attr.name.toLowerCase();
          const val = attr.value;
          if (name.startsWith('on')) {
            child.removeAttribute(attr.name);
            continue;
          }
          if ((name === 'href' || name === 'src' || name === 'xlink:href') && !isSafeHrefOrSrc(val)) {
            child.removeAttribute(attr.name);
            continue;
          }
          if (name === 'style' && /expression\s*\(|javascript:|url\s*\(\s*['"]?\s*javascript:/i.test(val)) {
            child.removeAttribute(attr.name);
          }
        }
        sanitizeNode(child);
      }
    };
    sanitizeNode(doc.body);
    return doc.body.innerHTML.trim();
  }

  // Fallback sanitizer for Node test environment without DOMParser
  return input
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, '')
    .replace(/<(object|embed|form|base|meta|link)\b[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, '$1="#"')
    .trim();
}

// ============================================================================
// Deterministic JS Object-Array Parser (NO eval / NO new Function)
// ============================================================================

class JsLiteralScanner {
  public pos = 0;
  private readonly src: string;

  constructor(src: string, startPos: number) {
    this.src = src;
    this.pos = startPos;
  }

  public skipWhitespaceAndComments(): void {
    while (this.pos < this.src.length) {
      const ch = this.src[this.pos];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\uFEFF') {
        this.pos += 1;
        continue;
      }
      if (ch === '/' && this.src[this.pos + 1] === '/') {
        this.pos += 2;
        while (this.pos < this.src.length && this.src[this.pos] !== '\n') {
          this.pos += 1;
        }
        continue;
      }
      if (ch === '/' && this.src[this.pos + 1] === '*') {
        this.pos += 2;
        while (
          this.pos < this.src.length &&
          !(this.src[this.pos] === '*' && this.src[this.pos + 1] === '/')
        ) {
          this.pos += 1;
        }
        this.pos = Math.min(this.src.length, this.pos + 2);
        continue;
      }
      break;
    }
  }

  private readEscapedChar(): string {
    const esc = this.src[this.pos];
    this.pos += 1;
    switch (esc) {
      case 'n':
        return '\n';
      case 'r':
        return '\r';
      case 't':
        return '\t';
      case 'b':
        return '\b';
      case 'f':
        return '\f';
      case '\\':
        return '\\';
      case "'":
        return "'";
      case '"':
        return '"';
      case '`':
        return '`';
      case '\n':
        return '';
      case '\r':
        if (this.src[this.pos] === '\n') this.pos += 1;
        return '';
      case 'u': {
        if (this.src[this.pos] === '{') {
          const end = this.src.indexOf('}', this.pos + 1);
          if (end !== -1) {
            const code = parseInt(this.src.slice(this.pos + 1, end), 16);
            this.pos = end + 1;
            if (!Number.isNaN(code)) return String.fromCodePoint(code);
          }
        } else {
          const hex = this.src.slice(this.pos, this.pos + 4);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) {
            this.pos += 4;
            return String.fromCharCode(parseInt(hex, 16));
          }
        }
        return 'u';
      }
      case 'x': {
        const hex = this.src.slice(this.pos, this.pos + 2);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          this.pos += 2;
          return String.fromCharCode(parseInt(hex, 16));
        }
        return 'x';
      }
      default:
        return esc ?? '';
    }
  }

  public readQuotedString(quote: '"' | "'" | '`'): string {
    // Assumes current pos points at opening quote
    this.pos += 1;
    let out = '';
    while (this.pos < this.src.length) {
      const ch = this.src[this.pos];
      if (ch === quote) {
        this.pos += 1;
        return out;
      }
      if (ch === '\\') {
        this.pos += 1;
        out += this.readEscapedChar();
        continue;
      }
      out += ch;
      this.pos += 1;
    }
    return out;
  }

  public readIdentifier(): string {
    const start = this.pos;
    while (this.pos < this.src.length) {
      const ch = this.src[this.pos];
      if (/[a-zA-Z0-9_$]/.test(ch)) {
        this.pos += 1;
      } else {
        break;
      }
    }
    return this.src.slice(start, this.pos);
  }

  public readValue(): unknown {
    this.skipWhitespaceAndComments();
    if (this.pos >= this.src.length) return undefined;
    const ch = this.src[this.pos];

    if (ch === '"' || ch === "'" || ch === '`') {
      let val = this.readQuotedString(ch);
      // Support simple string concatenation like "..." + "..."
      while (true) {
        const save = this.pos;
        this.skipWhitespaceAndComments();
        if (this.src[this.pos] === '+') {
          this.pos += 1;
          this.skipWhitespaceAndComments();
          const nextQ = this.src[this.pos];
          if (nextQ === '"' || nextQ === "'" || nextQ === '`') {
            val += this.readQuotedString(nextQ);
            continue;
          }
        }
        this.pos = save;
        break;
      }
      return val;
    }

    if (ch === '{') {
      return this.readObject();
    }

    if (ch === '[') {
      return this.readArray();
    }

    if (/[0-9\-+]/.test(ch)) {
      const start = this.pos;
      this.pos += 1;
      while (this.pos < this.src.length && /[0-9eE._+\-]/.test(this.src[this.pos])) {
        this.pos += 1;
      }
      const raw = this.src.slice(start, this.pos);
      const num = Number(raw);
      return Number.isNaN(num) ? raw : num;
    }

    const ident = this.readIdentifier();
    if (ident === 'true') return true;
    if (ident === 'false') return false;
    if (ident === 'null') return null;
    if (ident === 'undefined') return undefined;
    return ident || undefined;
  }

  public readObject(): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    if (this.src[this.pos] !== '{') return result;
    this.pos += 1;

    while (this.pos < this.src.length) {
      this.skipWhitespaceAndComments();
      const ch = this.src[this.pos];
      if (!ch || ch === '}') {
        if (ch === '}') this.pos += 1;
        break;
      }
      if (ch === ',') {
        this.pos += 1;
        continue;
      }

      let key = '';
      if (ch === '"' || ch === "'" || ch === '`') {
        key = this.readQuotedString(ch);
      } else {
        key = this.readIdentifier();
      }

      if (!key) {
        // Recover from unexpected token inside object
        this.pos += 1;
        continue;
      }

      this.skipWhitespaceAndComments();
      if (this.src[this.pos] === ':') {
        this.pos += 1;
        const val = this.readValue();
        result[key] = val;
      } else if (this.src[this.pos] === '(') {
        // Skip method shorthand if present
        this.skipBalanced('(', ')');
        this.skipWhitespaceAndComments();
        if (this.src[this.pos] === '{') this.skipBalanced('{', '}');
      } else {
        // Shorthand property
        result[key] = undefined;
      }

      this.skipWhitespaceAndComments();
      if (this.src[this.pos] === ',') {
        this.pos += 1;
      }
    }
    return result;
  }

  public readArray(): unknown[] {
    const items: unknown[] = [];
    if (this.src[this.pos] !== '[') return items;
    this.pos += 1;

    while (this.pos < this.src.length) {
      this.skipWhitespaceAndComments();
      const ch = this.src[this.pos];
      if (!ch || ch === ']') {
        if (ch === ']') this.pos += 1;
        break;
      }
      if (ch === ',') {
        this.pos += 1;
        continue;
      }
      const val = this.readValue();
      items.push(val);
      this.skipWhitespaceAndComments();
      if (this.src[this.pos] === ',') {
        this.pos += 1;
      }
    }
    return items;
  }

  private skipBalanced(open: string, close: string): void {
    if (this.src[this.pos] !== open) return;
    let depth = 0;
    while (this.pos < this.src.length) {
      const ch = this.src[this.pos];
      if (ch === '"' || ch === "'" || ch === '`') {
        this.readQuotedString(ch);
        continue;
      }
      if (ch === open) depth += 1;
      else if (ch === close) {
        depth -= 1;
        this.pos += 1;
        if (depth <= 0) return;
        continue;
      }
      this.pos += 1;
    }
  }
}

function extractScriptOpenOffsets(rawHtml: string): number[] {
  const offsets: number[] = [];
  const openRe = /<script\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = openRe.exec(rawHtml)) !== null) {
    offsets.push(match.index + match[0].length);
  }
  return offsets;
}

function tryExtractChaptersArrayFromScripts(
  rawHtml: string,
): ParsedImportedChapter[] | null {
  const offsets = extractScriptOpenOffsets(rawHtml);
  if (offsets.length === 0) return null;

  const declRe =
    /(?:^|[;\n\r])\s*(?:const|let|var|window\.)\s*(?:allChapters|chapters|novelChapters|STORY_CHAPTERS)\s*(?::[^=]+)?=\s*\[/m;

  for (let idx = 0; idx < offsets.length; idx++) {
    const start = offsets[idx];
    const slice = rawHtml.slice(start);
    const m = declRe.exec(slice);
    if (!m) continue;
    const bracketIndex = slice.indexOf('[', m.index);
    if (bracketIndex === -1) continue;

    const scanner = new JsLiteralScanner(slice, bracketIndex);
    const parsedArray = scanner.readArray();
    const mapped: ParsedImportedChapter[] = [];

    for (let i = 0; i < parsedArray.length; i++) {
      const item = parsedArray[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const obj = item as Record<string, unknown>;
      const rawContent = typeof obj.content === 'string' ? obj.content : '';
      const cleanContent = sanitizeImportedChapterHtml(rawContent);
      if (!cleanContent) continue;

      const num =
        typeof obj.num === 'string' && obj.num.trim()
          ? obj.num.trim()
          : `Bab ${i + 1}`;
      const title =
        typeof obj.title === 'string' && obj.title.trim()
          ? obj.title.trim()
          : `Bagian ${i + 1}`;
      const setting = typeof obj.setting === 'string' ? obj.setting.trim() : '';
      const feeling =
        typeof obj.feeling === 'string' && obj.feeling.trim()
          ? obj.feeling.trim()
          : undefined;

      mapped.push({
        num,
        title,
        setting,
        ...(feeling ? { feeling } : {}),
        isPrologue: Boolean(obj.isPrologue),
        isEnding: Boolean(obj.isEnding),
        bgm: normalizeBgmKey(obj.bgm),
        effect: normalizeVfxKey(obj.effect),
        content: cleanContent,
      });
    }

    if (mapped.length > 0) {
      return mapped;
    }
  }

  return null;
}

function extractHtmlMetadata(
  rawHtml: string,
  fileName?: string,
): {
  title: string;
  subtitle: string;
  authorName: string;
  synopsis: string;
} {
  let rawTitle = '';
  let subtitle = '';
  let authorName = '';
  let synopsis = '';

  if (typeof DOMParser !== 'undefined') {
    const parser = new DOMParser();
    const doc = parser.parseFromString(rawHtml, 'text/html');

    const coverTitle = doc.querySelector(
      '.cover-title, .book-title, [data-novel-title], h1.title',
    )?.textContent?.trim();
    const docTitle = doc.title?.trim() || '';
    rawTitle = coverTitle || cleanDocumentTitle(docTitle);

    subtitle =
      doc
        .querySelector('.cover-subtitle, .book-subtitle, [data-novel-subtitle]')
        ?.textContent?.trim() || '';

    const metaAuthor = doc
      .querySelector('meta[name="author"]')
      ?.getAttribute('content')
      ?.trim();
    const coverAuthor = doc
      .querySelector('.cover-author, .author-name, [data-novel-author]')
      ?.textContent?.trim();
    authorName = (coverAuthor || metaAuthor || '').replace(/^oleh\s+/i, '').trim();

    synopsis =
      doc
        .querySelector('meta[name="description"]')
        ?.getAttribute('content')
        ?.trim() ||
      doc.querySelector('.cover-synopsis, .synopsis')?.textContent?.trim() ||
      '';
  } else {
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(rawHtml);
    const coverTitleMatch =
      /<[^>]*class=["'][^"']*(?:cover-title|book-title)[^"']*["'][^>]*>([\s\S]*?)<\/[^>]+>/i.exec(
        rawHtml,
      );
    rawTitle = coverTitleMatch
      ? stripTagsText(coverTitleMatch[1])
      : titleMatch
        ? cleanDocumentTitle(stripTagsText(titleMatch[1]))
        : '';

    const coverSubMatch =
      /<[^>]*class=["'][^"']*(?:cover-subtitle|book-subtitle)[^"']*["'][^>]*>([\s\S]*?)<\/[^>]+>/i.exec(
        rawHtml,
      );
    if (coverSubMatch) subtitle = stripTagsText(coverSubMatch[1]);

    const descMatch =
      /<meta\b[^>]*name=["']description["'][^>]*content=["']([^"']*)["'][^>]*>/i.exec(
        rawHtml,
      ) ||
      /<meta\b[^>]*content=["']([^"']*)["'][^>]*name=["']description["'][^>]*>/i.exec(
        rawHtml,
      );
    if (descMatch) synopsis = decodeBasicEntities(descMatch[1]).trim();

    const coverAuthorMatch =
      /<[^>]*class=["'][^"']*(?:cover-author|author-name)[^"']*["'][^>]*>([\s\S]*?)<\/[^>]+>/i.exec(
        rawHtml,
      );
    const authorMatch =
      /<meta\b[^>]*name=["']author["'][^>]*content=["']([^"']*)["'][^>]*>/i.exec(
        rawHtml,
      ) ||
      /<meta\b[^>]*content=["']([^"']*)["'][^>]*name=["']author["'][^>]*>/i.exec(
        rawHtml,
      );
    const rawAuthor = coverAuthorMatch
      ? stripTagsText(coverAuthorMatch[1])
      : authorMatch
        ? decodeBasicEntities(authorMatch[1]).trim()
        : '';
    authorName = rawAuthor.replace(/^oleh\s+/i, '').trim();
  }

  return {
    title: rawTitle || cleanFileBaseName(fileName),
    subtitle,
    authorName,
    synopsis,
  };
}

function tryExtractChaptersFromGenericHtml(
  rawHtml: string,
  fallbackTitle: string,
): { sourceFormat: 'html-sections' | 'single-document'; chapters: ParsedImportedChapter[] } {
  const sanitizedFullBody = (() => {
    const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(rawHtml);
    return sanitizeImportedChapterHtml(bodyMatch ? bodyMatch[1] : rawHtml);
  })();

  if (typeof DOMParser !== 'undefined') {
    const parser = new DOMParser();
    const doc = parser.parseFromString(rawHtml, 'text/html');
    doc.body
      .querySelectorAll('script, style, noscript, nav')
      .forEach((el) => el.remove());

    // 1. Check explicit chapter containers
    const chapterContainers = Array.from(
      doc.body.querySelectorAll('section.chapter, article.chapter, [data-chapter], article'),
    );
    if (chapterContainers.length >= 2) {
      const chapters: ParsedImportedChapter[] = [];
      chapterContainers.forEach((container, idx) => {
        const headingEl = container.querySelector('h1, h2, h3');
        const chTitle =
          container.getAttribute('data-chapter-title')?.trim() ||
          headingEl?.textContent?.trim() ||
          `Bagian ${idx + 1}`;
        const chNum =
          container.getAttribute('data-chapter-num')?.trim() || `Bab ${idx + 1}`;
        if (headingEl) headingEl.remove();
        const cleaned = sanitizeImportedChapterHtml(container.innerHTML);
        if (!cleaned) return;
        chapters.push({
          num: chNum,
          title: chTitle,
          setting: '',
          isPrologue: /prolog/i.test(chNum) || /prolog/i.test(chTitle),
          isEnding: false,
          bgm: 'default',
          effect: 'none',
          content: cleaned,
        });
      });
      if (chapters.length >= 2) {
        return { sourceFormat: 'html-sections', chapters };
      }
    }

    // 2. Check splitting by top-level <h1> or <h2> headings
    const headings = Array.from(doc.body.querySelectorAll('h1, h2')).filter(
      (h) => (h.textContent?.trim().length ?? 0) > 0,
    );
    if (headings.length >= 2) {
      const rootChildren = Array.from(doc.body.children);
      const hasTopLevelHeadings = rootChildren.some(
        (el) => el.tagName === 'H1' || el.tagName === 'H2',
      );
      if (hasTopLevelHeadings) {
        const chapters: ParsedImportedChapter[] = [];
        let currentTitle = '';
        let currentParts: string[] = [];

        const flushSection = () => {
          const joined = sanitizeImportedChapterHtml(currentParts.join('\n'));
          if (!joined) return;
          const idx = chapters.length;
          const headingText = currentTitle || `Bagian ${idx + 1}`;
          chapters.push({
            num: `Bab ${idx + 1}`,
            title: headingText,
            setting: '',
            isPrologue: idx === 0 && /prolog/i.test(headingText),
            isEnding: false,
            bgm: 'default',
            effect: 'none',
            content: joined,
          });
        };

        for (const el of rootChildren) {
          if (el.tagName === 'H1' || el.tagName === 'H2') {
            if (currentParts.length > 0) {
              flushSection();
            }
            currentTitle = el.textContent?.trim() || '';
            currentParts = [];
          } else {
            currentParts.push(el.outerHTML);
          }
        }
        flushSection();

        if (chapters.length >= 2) {
          return { sourceFormat: 'html-sections', chapters };
        }
      }
    }

    const bodyCleaned = sanitizeImportedChapterHtml(doc.body.innerHTML);
    if (bodyCleaned) {
      return {
        sourceFormat: 'single-document',
        chapters: [
          {
            num: 'Bagian 1',
            title: fallbackTitle,
            setting: '',
            isPrologue: false,
            isEnding: false,
            bgm: 'default',
            effect: 'none',
            content: bodyCleaned,
          },
        ],
      };
    }
  }

  // Fallback for Node test env or empty DOM
  const fallbackContent = sanitizedFullBody || '<p></p>';
  return {
    sourceFormat: 'single-document',
    chapters: [
      {
        num: 'Bagian 1',
        title: fallbackTitle,
        setting: '',
        isPrologue: false,
        isEnding: false,
        bgm: 'default',
        effect: 'none',
        content: fallbackContent,
      },
    ],
  };
}

/**
 * Parses a standalone novel HTML file (either single-file reader with `allChapters = [...]`
 * or standard multi-section / single-document HTML) into structured metadata + chapters.
 */
export function parseNovelHtmlFile(
  rawHtml: string,
  fileName?: string,
): ParsedImportedHtmlNovel {
  const input = (rawHtml || '').trim();
  if (!input) {
    throw new Error('File HTML kosong atau tidak dapat dibaca.');
  }

  const meta = extractHtmlMetadata(input, fileName);
  const scriptChapters = tryExtractChaptersArrayFromScripts(input);

  if (scriptChapters && scriptChapters.length > 0) {
    const firstBgm =
      scriptChapters.find((c) => c.bgm !== 'default')?.bgm ?? 'default';
    return {
      title: meta.title,
      subtitle: meta.subtitle,
      authorName: meta.authorName,
      synopsis: meta.synopsis,
      workType: scriptChapters.length > 1 ? 'novel' : 'cerpen',
      defaultBgm: firstBgm,
      sourceFormat: 'allChapters-script',
      chapters: scriptChapters,
    };
  }

  const generic = tryExtractChaptersFromGenericHtml(input, meta.title);
  if (
    generic.chapters.length === 0 ||
    generic.chapters.every((c) => !stripTagsText(c.content))
  ) {
    throw new Error(
      'Tidak ditemukan konten bab atau teks cerita yang valid di dalam file HTML ini.',
    );
  }

  return {
    title: meta.title,
    subtitle: meta.subtitle,
    authorName: meta.authorName,
    synopsis: meta.synopsis,
    workType: generic.chapters.length > 1 ? 'novel' : 'cerpen',
    defaultBgm: 'default',
    sourceFormat: generic.sourceFormat,
    chapters: generic.chapters,
  };
}
