'use strict';

const fs = require('fs');
const path = require('path');

// 本地图片尺寸读取缓存：key 为绝对路径，value 为 { mtimeMs, size, dims }
const imageDimCache = new Map();

// 判定 `/` 之后是否开启正则表达式字面量的前置关键词集合
const REGEX_PREFIX_KEYWORDS = new Set([
  'return', 'case', 'throw', 'typeof', 'void', 'delete',
  'in', 'instanceof', 'of', 'new', 'yield', 'await', 'else', 'do'
]);

// HTML 压缩时需要原样保留内部空白的敏感标签正则
const HTML_PROTECTED_BLOCK_RE = /<pre\b[^>]*>[\s\S]*?<\/pre>|<code\b[^>]*>[\s\S]*?<\/code>|<textarea\b[^>]*>[\s\S]*?<\/textarea>|<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>/gi;

/**
 * 解码常见 HTML 实体，用于从标题 HTML 中提取纯文本
 * @param {string} text 包含 HTML 实体的文本
 * @returns {string} 解码后的纯文本
 */
function decodeHtmlEntities(text) {
  return String(text || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, '\'')
    .replace(/&nbsp;/g, ' ');
}

/**
 * 转义 HTML 属性中的特殊字符
 * @param {string} value 原始属性值
 * @returns {string} 转义后的属性值
 */
function escapeHtmlAttr(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * 将标题文本转换为稳定的 URL 锚点 slug
 * @param {string} text 标题纯文本
 * @returns {string} 锚点 ID 基础串
 */
function slugifyHeading(text) {
  return String(text || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^\w\-\u4e00-\u9fff]/g, '');
}

/**
 * 从单个 HTML 标签属性串中提取指定属性值
 * @param {string} attrs 标签属性片段
 * @param {string} name 属性名
 * @returns {string} 属性值（未找到返回空串）
 */
function getHtmlAttr(attrs, name) {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const matched = attrs.match(re);
  if (!matched) return '';
  return matched[1] !== undefined ? matched[1] : (matched[2] !== undefined ? matched[2] : matched[3]);
}

/**
 * 在 HTML 标签属性串中设置或追加属性值
 * @param {string} attrs 原始属性片段
 * @param {string} name 属性名
 * @param {string} value 属性值
 * @returns {string} 更新后的属性片段
 */
function setHtmlAttr(attrs, name, value) {
  const re = new RegExp(`(\\b${name}\\s*=\\s*)(?:"[^"]*"|'[^']*'|[^\\s>]+)`, 'i');
  const escaped = escapeHtmlAttr(value);
  if (re.test(attrs)) {
    return attrs.replace(re, `$1"${escaped}"`);
  }
  return `${attrs} ${name}="${escaped}"`;
}

/**
 * 向 HTML 标签属性串的 class 属性追加一个类名（已存在时不重复追加）
 * @param {string} attrs 原始属性片段
 * @param {string} className 要追加的类名
 * @returns {string} 更新后的属性片段
 */
function addHtmlClass(attrs, className) {
  const existing = getHtmlAttr(attrs, 'class');
  if (!existing) {
    return `${attrs} class="${className}"`;
  }
  const tokens = existing.trim().split(/\s+/);
  if (tokens.includes(className)) return attrs;
  return setHtmlAttr(attrs, 'class', `${existing.trim()} ${className}`);
}

/**
 * 从二进制 Buffer 解析 PNG/GIF/JPEG/WebP 图像的真实像素宽高
 * @param {Buffer} buf 文件字节缓冲
 * @param {string} ext 小写扩展名（含点号）
 * @returns {{ width: number, height: number } | null} 宽高信息，无法识别返回 null
 */
function parseBinaryImageDimensions(buf, ext) {
  if (!buf || buf.length < 10) return null;

  // PNG: 8 字节签名 + IHDR 块，16..24 字节为大端宽高
  if (ext === '.png' && buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) {
    return {
      width: buf.readUInt32BE(16),
      height: buf.readUInt32BE(20)
    };
  }

  // GIF: GIF87a / GIF89a 头部后 6..10 字节为小端宽高
  if (ext === '.gif' && buf.length >= 10 && buf.toString('ascii', 0, 3) === 'GIF') {
    return {
      width: buf.readUInt16LE(6),
      height: buf.readUInt16LE(8)
    };
  }

  // WebP: RIFF....WEBP，支持 VP8 / VP8L / VP8X 三种编码块
  if (ext === '.webp' && buf.length >= 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8X') {
      return {
        width: 1 + buf.readUIntLE(24, 3),
        height: 1 + buf.readUIntLE(27, 3)
      };
    }
    if (chunk === 'VP8 ' && buf.length >= 30) {
      return {
        width: buf.readUInt16LE(26) & 0x3fff,
        height: buf.readUInt16LE(28) & 0x3fff
      };
    }
    if (chunk === 'VP8L' && buf.length >= 25) {
      const bits = buf.readUInt32LE(21);
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >> 14) & 0x3fff) + 1
      };
    }
    return null;
  }

  // JPEG: 遍历 SOI 之后的 marker 段，找到 SOF 帧读取宽高
  if ((ext === '.jpg' || ext === '.jpeg') && buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 < buf.length) {
      if (buf[offset] !== 0xff) break;
      while (offset < buf.length && buf[offset] === 0xff) offset += 1;
      if (offset >= buf.length) break;

      const marker = buf[offset];
      offset += 1;

      // 独立无长度字段的标记（RST0-RST7 / SOI / EOI / TEM）
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) continue;
      if (offset + 2 > buf.length) break;

      const segLen = buf.readUInt16BE(offset);
      if (segLen < 2 || offset + segLen > buf.length) break;

      // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15 携带图像宽高
      const isSof = (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && offset + 7 < buf.length) {
        return {
          height: buf.readUInt16BE(offset + 3),
          width: buf.readUInt16BE(offset + 5)
        };
      }

      offset += segLen;
    }
  }

  return null;
}

/**
 * 解析 SVG 文件的固有宽高（优先读取 width/height，其次从 viewBox 推导）
 * @param {string} svgText SVG 文本内容
 * @returns {{ width: number, height: number } | null} 宽高信息
 */
function parseSvgDimensions(svgText) {
  const tagMatch = svgText.match(/<svg\b[^>]*>/i);
  if (!tagMatch) return null;
  const tag = tagMatch[0];

  const widthRaw = parseFloat(getHtmlAttr(tag, 'width'));
  const heightRaw = parseFloat(getHtmlAttr(tag, 'height'));
  if (Number.isFinite(widthRaw) && Number.isFinite(heightRaw) && widthRaw > 0 && heightRaw > 0) {
    return { width: Math.round(widthRaw), height: Math.round(heightRaw) };
  }

  const viewBox = getHtmlAttr(tag, 'viewBox');
  if (viewBox) {
    const parts = viewBox.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && Number.isFinite(parts[2]) && Number.isFinite(parts[3]) && parts[2] > 0 && parts[3] > 0) {
      return { width: Math.round(parts[2]), height: Math.round(parts[3]) };
    }
  }

  return null;
}

/**
 * 读取本地图片文件的真实像素尺寸（带文件 mtime/size 内存缓存）
 * @param {string} src HTML 中 <img> 的 src 值
 * @returns {{ width: number, height: number } | null} 图片尺寸
 */
function resolveLocalImageDimensions(src) {
  if (!src || /^(?:https?:|data:|\/\/)/i.test(src)) return null;

  let cleanSrc = src.split('?')[0].split('#')[0];
  try {
    cleanSrc = decodeURIComponent(cleanSrc);
  } catch (error) {
    return null;
  }

  const relativePath = cleanSrc.replace(/^\/+/, '');
  if (!relativePath) return null;

  const themeSourceDir = hexo.theme.source_dir || path.join(hexo.theme.base_dir || hexo.theme_dir, 'source');
  const candidates = [
    path.join(hexo.source_dir, relativePath),
    path.join(themeSourceDir, relativePath)
  ];

  let filePath = '';
  let stat = null;
  for (let i = 0; i < candidates.length; i += 1) {
    if (fs.existsSync(candidates[i])) {
      const candidateStat = fs.statSync(candidates[i]);
      if (candidateStat.isFile()) {
        filePath = candidates[i];
        stat = candidateStat;
        break;
      }
    }
  }

  if (!filePath || !stat) return null;

  const cached = imageDimCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.dims;
  }

  const ext = path.extname(filePath).toLowerCase();
  let dims = null;
  if (ext === '.svg') {
    dims = parseSvgDimensions(fs.readFileSync(filePath, 'utf8'));
  } else {
    dims = parseBinaryImageDimensions(fs.readFileSync(filePath), ext);
  }

  if (dims && (!dims.width || !dims.height)) {
    dims = null;
  }

  imageDimCache.set(filePath, {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    dims
  });

  return dims;
}

/**
 * 为文章 HTML 中的所有 <img> 静态注入宽高、异步解码、预览类名及首图/非首图加载优先级
 * @param {string} html 文章 HTML 片段
 * @returns {string} 增强后的 HTML 片段
 */
function enhanceHtmlImages(html) {
  if (!html || !html.includes('<img')) return html;

  let imageIndex = 0;
  return html.replace(/<img\b([^>]*?)(\/?)>/gi, function replaceImg(match, rawAttrs, selfClose) {
    let attrs = rawAttrs || '';
    const src = getHtmlAttr(attrs, 'src');

    attrs = addHtmlClass(attrs, 'previewable-image');

    if (!/\bdecoding\s*=/i.test(attrs)) {
      attrs += ' decoding="async"';
    }

    // 第一张图作为潜在 LCP 目标优先加载，后续图片启用原生懒加载
    if (imageIndex === 0) {
      if (!/\bfetchpriority\s*=/i.test(attrs)) {
        attrs += ' fetchpriority="high"';
      }
    } else if (!/\bloading\s*=/i.test(attrs)) {
      attrs += ' loading="lazy"';
    }

    // 补充真实像素尺寸以彻底消除图片加载导致的布局抖动（CLS）
    if (!/\bwidth\s*=/i.test(attrs) && !/\bheight\s*=/i.test(attrs)) {
      const dims = resolveLocalImageDimensions(src);
      if (dims) {
        attrs += ` width="${dims.width}" height="${dims.height}"`;
      }
    }

    imageIndex += 1;
    return `<img${attrs}${selfClose}>`;
  });
}

/**
 * 静态处理文章标题（h2-h6）：补全唯一 id、注入 .header-anchor，并收集 h2-h4 目录项
 * @param {string} html 文章 HTML 正文
 * @param {boolean} collectToc 是否收集目录数据
 * @returns {{ html: string, tocItems: Array<{ id: string, level: number, text: string }> }} 处理后的正文与目录数组
 */
function enhanceHeadingsAndExtractToc(html, collectToc) {
  if (!html || !/<h[2-6]\b/i.test(html)) {
    return { html, tocItems: [] };
  }

  const usedIds = new Set();
  const tocItems = [];

  const updatedHtml = html.replace(/<h([2-6])\b([^>]*)>([\s\S]*?)<\/h\1>/gi, function replaceHeading(match, levelStr, rawAttrs, innerHtml) {
    // 剔除已有的锚点链接与 HTML 标签，提取纯文本标题
    const withoutAnchor = innerHtml.replace(/<a\b[^>]*class="[^"]*(?:headerlink|header-anchor)[^"]*"[^>]*>[\s\S]*?<\/a>/gi, '');
    const plainText = decodeHtmlEntities(withoutAnchor.replace(/<[^>]+>/g, '')).trim();
    if (!plainText) return match;

    let attrs = rawAttrs || '';
    let id = getHtmlAttr(attrs, 'id');
    if (!id) {
      const base = slugifyHeading(plainText) || 'section';
      let candidate = base;
      let count = 1;
      while (usedIds.has(candidate)) {
        count += 1;
        candidate = `${base}-${count}`;
      }
      id = candidate;
      attrs = setHtmlAttr(attrs, 'id', id);
    }
    usedIds.add(id);

    const level = parseInt(levelStr, 10);
    if (collectToc && level >= 2 && level <= 4) {
      tocItems.push({ id, level, text: plainText });
    }

    // 已经存在 header-anchor 时直接保留
    if (/class="[^"]*\bheader-anchor\b/i.test(innerHtml)) {
      return `<h${levelStr}${attrs}>${innerHtml}</h${levelStr}>`;
    }

    const ariaLabel = escapeHtmlAttr(`跳转到 ${plainText}`);
    const anchorHtml = `<a class="header-anchor" href="#${escapeHtmlAttr(id)}" aria-label="${ariaLabel}">#</a>`;

    // 若 marked 已生成空 .headerlink，直接替换为统一的 .header-anchor
    const hasHeaderLink = /<a\b[^>]*class="[^"]*\bheaderlink\b[^"]*"[^>]*>[\s\S]*?<\/a>/i.test(innerHtml);
    const nextInner = hasHeaderLink
      ? innerHtml.replace(/<a\b[^>]*class="[^"]*\bheaderlink\b[^"]*"[^>]*>[\s\S]*?<\/a>/i, anchorHtml)
      : `${anchorHtml}${innerHtml}`;

    return `<h${levelStr}${attrs}>${nextInner}</h${levelStr}>`;
  });

  return { html: updatedHtml, tocItems };
}

/**
 * 安全压缩 HTML：跳过敏感代码块标签，仅去除注释与含换行符的标签间缩进空白
 * @param {string} html 渲染后的完整 HTML 文档
 * @returns {string} 压缩后的 HTML 文档
 */
function minifyHtml(html) {
  if (!html || typeof html !== 'string') return html;

  let result = '';
  let lastIndex = 0;
  HTML_PROTECTED_BLOCK_RE.lastIndex = 0;

  let match;
  while ((match = HTML_PROTECTED_BLOCK_RE.exec(html)) !== null) {
    result += compactHtmlFragment(html.slice(lastIndex, match.index));
    result += match[0];
    lastIndex = HTML_PROTECTED_BLOCK_RE.lastIndex;
  }

  result += compactHtmlFragment(html.slice(lastIndex));
  return result.trim();
}

/**
 * 压缩单个普通 HTML 片段（不含 pre/code/textarea/script/style）
 * @param {string} fragment 普通 HTML 片段
 * @returns {string} 压缩后的片段
 */
function compactHtmlFragment(fragment) {
  if (!fragment) return '';
  return fragment
    .replace(/<!--(?!\[if)[\s\S]*?-->/g, '')
    .replace(/>[ \t]*[\r\n]+\s*</g, '><')
    .replace(/[ \t]*[\r\n]+[ \t]*/g, ' ')
    .replace(/[ \t]{2,}/g, ' ');
}

/**
 * 判断在当前词法上下文中 `/` 是否启动正则表达式字面量
 * @param {string} prevChar 前一个非空白有效字符
 * @param {string} prevWord 前一个完整标识符
 * @returns {boolean} true 表示正则字面量起点，false 表示除号
 */
function canStartRegex(prevChar, prevWord) {
  if (!prevChar) return true;
  if (REGEX_PREFIX_KEYWORDS.has(prevWord)) return true;
  return '(,=:[!&|?{};\n+-*%^~<>'.includes(prevChar);
}

/**
 * 词法级安全压缩 JS：剥离注释、行首尾缩进与空行，保留语句换行与字符串内部原貌
 * @param {string} source 原始 JS 源码
 * @returns {string} 压缩后的 JS 代码
 */
function minifyJsPreserveLines(source) {
  if (!source) return '';

  const len = source.length;
  let i = 0;
  let out = '';
  let prevChar = '';
  let prevWord = '';
  let currentWord = '';
  let atLineStart = true;

  const flushWord = () => {
    if (currentWord) {
      prevWord = currentWord;
      currentWord = '';
    }
  };

  // 输出换行前裁剪行尾悬空空白，并折叠连续空行
  const emitNewline = () => {
    let end = out.length;
    while (end > 0 && (out[end - 1] === ' ' || out[end - 1] === '\t')) {
      end -= 1;
    }
    if (end !== out.length) {
      out = out.slice(0, end);
    }
    if (out.length > 0 && out[out.length - 1] !== '\n') {
      out += '\n';
    }
    prevChar = '\n';
    atLineStart = true;
  };

  while (i < len) {
    const ch = source[i];
    const next = i + 1 < len ? source[i + 1] : '';

    // 1. 字符串与模板字符串：内部所有字符与换行原样保留
    if (ch === '\'' || ch === '"' || ch === '`') {
      flushWord();
      atLineStart = false;
      const quote = ch;
      out += ch;
      i += 1;
      while (i < len) {
        const c = source[i];
        out += c;
        if (c === '\\' && i + 1 < len) {
          out += source[i + 1];
          i += 2;
          continue;
        }
        i += 1;
        if (c === quote) break;
      }
      prevChar = quote;
      prevWord = '';
      continue;
    }

    // 2. 单行注释 // ...
    if (ch === '/' && next === '/') {
      flushWord();
      i += 2;
      while (i < len && source[i] !== '\n') i += 1;
      continue;
    }

    // 3. 多行注释 /* ... */
    if (ch === '/' && next === '*') {
      flushWord();
      const end = source.indexOf('*/', i + 2);
      const commentBody = end === -1 ? source.slice(i + 2) : source.slice(i + 2, end);
      i = end === -1 ? len : end + 2;
      // 跨行多行注释转成换行，单行多行注释在非行首时补单空格防 token 粘连
      if (commentBody.includes('\n')) {
        emitNewline();
      } else if (!atLineStart && out.length > 0 && out[out.length - 1] !== ' ') {
        out += ' ';
      }
      continue;
    }

    // 4. 正则表达式字面量 /pattern/flags
    if (ch === '/' && canStartRegex(prevChar, prevWord)) {
      flushWord();
      atLineStart = false;
      out += '/';
      i += 1;
      let inCharClass = false;
      while (i < len) {
        const c = source[i];
        out += c;
        if (c === '\\' && i + 1 < len) {
          out += source[i + 1];
          i += 2;
          continue;
        }
        if (c === '[') inCharClass = true;
        else if (c === ']') inCharClass = false;
        i += 1;
        if (c === '/' && !inCharClass) break;
      }
      while (i < len && /[a-z]/i.test(source[i])) {
        out += source[i];
        i += 1;
      }
      prevChar = '/';
      prevWord = '';
      continue;
    }

    // 5. 换行与空白处理
    if (ch === '\r') {
      i += 1;
      continue;
    }

    if (ch === '\n') {
      flushWord();
      emitNewline();
      i += 1;
      continue;
    }

    if (ch === ' ' || ch === '\t') {
      flushWord();
      if (!atLineStart && out.length > 0 && out[out.length - 1] !== ' ') {
        out += ' ';
      }
      i += 1;
      continue;
    }

    if (/[A-Za-z0-9_$]/.test(ch)) {
      currentWord += ch;
    } else {
      flushWord();
      prevWord = '';
    }

    atLineStart = false;
    prevChar = ch;
    out += ch;
    i += 1;
  }

  return out.trim();
}

// 构建期增强文章与页面 HTML：静态锚点、TOC 提取、图片尺寸与加载优先级
hexo.extend.filter.register('after_post_render', function enhancePostHtml(data) {
  if (!data) return data;

  const isPost = data.layout === 'post';

  if (typeof data.content === 'string' && data.content) {
    const headingResult = enhanceHeadingsAndExtractToc(data.content, isPost && data.toc !== false);
    data.content = enhanceHtmlImages(headingResult.html);
    if (isPost) {
      data.toc_items = headingResult.tocItems;
    }
  }

  if (typeof data.excerpt === 'string' && data.excerpt) {
    data.excerpt = enhanceHtmlImages(data.excerpt);
  }

  return data;
});

// 构建期安全压缩渲染后的 HTML 输出
hexo.extend.filter.register('after_render:html', function compressRenderedHtml(html) {
  return minifyHtml(html);
});

// 构建期压缩主题自研 JS 路由输出，保持源码清晰可读的同时大幅减小线上体积
hexo.extend.filter.register('after_generate', function compressThemeJs() {
  const themeSourceDir = hexo.theme.source_dir || path.join(hexo.theme.base_dir || hexo.theme_dir, 'source');
  // 评论未启用时不发布可选模块，目录脚本只在有目录的页面按需使用。
  const files = ['js/theme.js', 'js/post-toc.js'];
  if (hexo.theme.config.giscus && hexo.theme.config.giscus.enable) {
    files.push('js/giscus.js');
  } else {
    hexo.route.remove('js/giscus.js');
  }
  for (const file of files) {
    const source = fs.readFileSync(path.join(themeSourceDir, file), 'utf8');
    hexo.route.set(file, minifyJsPreserveLines(source));
  }
});

// 从已渲染的正文 HTML 中提取 h2-h4 目录项，确保命中 db.json 增量构建时也能稳定输出 SSR 目录
hexo.extend.helper.register('extract_toc_items', function extractTocItems(html) {
  if (!html || typeof html !== 'string' || !/<h[2-4]\b/i.test(html)) return [];

  const items = [];
  const headingRe = /<h([2-4])\b([^>]*)>([\s\S]*?)<\/h\1>/gi;
  let match;
  while ((match = headingRe.exec(html)) !== null) {
    const id = getHtmlAttr(match[2] || '', 'id');
    if (!id) continue;
    const withoutAnchor = (match[3] || '').replace(/<a\b[^>]*class="[^"]*(?:headerlink|header-anchor)[^"]*"[^>]*>[\s\S]*?<\/a>/gi, '');
    const text = decodeHtmlEntities(withoutAnchor.replace(/<[^>]+>/g, '')).trim();
    if (!text) continue;
    items.push({
      id,
      level: parseInt(match[1], 10),
      text
    });
  }
  return items;
});
