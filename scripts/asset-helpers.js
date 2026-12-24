'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const assetVersions = new Map();
const inlineStyleCache = new Map();
const inlineSvgCache = new Map();
const live2dModelCache = new Map();
// 上限按最终写入单页的 UTF-8 字节累计，包含模板标签，不依赖网络压缩率。
const TAG_PAGE_BUDGET = 3 * 1024;
const tagPages = new Map();

// 需要内联到首屏 <head> 的核心样式文件（按加载顺序排列）
const INLINE_STYLE_FILES = [
  'vendor/nanoreset/nanoreset.min.css',
  'css/theme.css'
];

/**
 * 获取当前主题的 source 目录路径
 * @returns {string} 主题 source 绝对路径
 */
function getThemeSourceDir() {
  return hexo.theme.source_dir || path.join(hexo.theme.base_dir || hexo.theme_dir, 'source');
}

/**
 * 安全压缩 CSS：移除注释与多余空白，完整保留字符串、calc() 空格与 CSS 嵌套语法
 * @param {string} source 原始 CSS 字符串
 * @returns {string} 压缩后的 CSS 字符串
 */
function minifyCss(source) {
  if (!source) return '';

  let out = '';
  const len = source.length;
  let i = 0;
  let quote = '';
  let pendingSpace = false;

  while (i < len) {
    const ch = source[i];
    const next = i + 1 < len ? source[i + 1] : '';

    // 字符串字面量内部原样保留
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < len) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = '';
      i += 1;
      continue;
    }

    // 跳过 /* ... */ 块级注释
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }

    if (ch === '"' || ch === '\'') {
      if (pendingSpace && out.length > 0 && !'{};,>~(:'.includes(out[out.length - 1])) {
        out += ' ';
      }
      pendingSpace = false;
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f') {
      pendingSpace = true;
      i += 1;
      continue;
    }

    // 去除声明块末尾多余分号（如 `color:#fff;}` -> `color:#fff}`）
    if (ch === '}' && out.length > 0 && out[out.length - 1] === ';') {
      out = out.slice(0, -1);
    }

    // 仅在必要边界保留单个空格，保留 `:` 前的空格以防后代伪类选择器被合并
    if (pendingSpace && out.length > 0) {
      const prev = out[out.length - 1];
      if (!'{};,>~(:'.includes(prev) && !'{};,>~)'.includes(ch)) {
        out += ' ';
      }
    }
    pendingSpace = false;

    out += ch;
    i += 1;
  }

  return out.trim();
}

/**
 * HTML 属性值转义，避免内联 SVG 注入非法属性字符
 * @param {string} value 原始属性值
 * @returns {string} 转义后的属性值
 */
function escapeAttrValue(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * 清理 SVG 源码中的 XML 声明、DOCTYPE、注释及冗余空白，并按需覆写根标签属性
 * @param {string} rawSvg 原始 SVG 文本
 * @param {Record<string, string|number>} attrs 需要覆写或附加到 <svg> 的属性表
 * @returns {string} 精简后的内联 SVG 片段
 */
function cleanAndPatchSvg(rawSvg, attrs) {
  const cleaned = rawSvg
    .replace(/^\uFEFF/, '')
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\r?\n\s*/g, ' ')
    .replace(/>\s+</g, '><')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!attrs || typeof attrs !== 'object') return cleaned;

  return cleaned.replace(/<svg\b([^>]*)>/i, function replaceSvgTag(match, rawAttrs) {
    let nextAttrs = rawAttrs || '';
    const keys = Object.keys(attrs);

    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      const val = attrs[key];
      if (val === undefined || val === null || val === false) continue;

      const escapedVal = escapeAttrValue(val);
      const attrRegex = new RegExp(`\\s${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}=(?:"[^"]*"|'[^']*')`, 'i');
      if (attrRegex.test(nextAttrs)) {
        nextAttrs = nextAttrs.replace(attrRegex, ` ${key}="${escapedVal}"`);
      } else {
        nextAttrs += ` ${key}="${escapedVal}"`;
      }
    }

    return `<svg${nextAttrs}>`;
  });
}

// 主题里的静态资源地址带上内容哈希，内容变了地址才变，可以放心设置长缓存
hexo.extend.helper.register('asset_url', function assetUrl(assetPath) {
  const publicPath = this.url_for(assetPath);
  const file = path.join(getThemeSourceDir(), assetPath.split('?')[0]);

  let stat;
  try {
    stat = fs.statSync(file);
  } catch (error) {
    return publicPath;
  }

  const cached = assetVersions.get(file);
  if (!cached || cached.mtimeMs !== stat.mtimeMs || cached.size !== stat.size) {
    assetVersions.set(file, {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      version: crypto
        .createHash('md5')
        .update(fs.readFileSync(file))
        .digest('hex')
        .slice(0, 8)
    });
  }

  return `${publicPath}?v=${assetVersions.get(file).version}`;
});

// 每个源文件只压缩一次，直接访问 CSS 和内联样式共用缓存。
function readCompressedStyle(assetPath) {
  const file = path.join(getThemeSourceDir(), assetPath);
  const stat = fs.statSync(file);
  const cached = inlineStyleCache.get(file);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.css;
  }

  const css = minifyCss(fs.readFileSync(file, 'utf8'));
  inlineStyleCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, css });
  return css;
}

// 公共样式在切页时一直保留。
hexo.extend.helper.register('inline_styles', function inlineStyles() {
  return INLINE_STYLE_FILES.map(readCompressedStyle).join('');
});

// 根据正文或首页实际展示的摘要决定是否需要高亮，统一跟随页面快照切换。
hexo.extend.helper.register('inline_page_styles', function inlinePageStyles() {
  const page = this.page;
  const files = [];
  const codeBlock = /<pre\b|<figure\b[^>]*\bhighlight\b/i;
  const hasCode = this.is_home()
    ? page.posts.toArray().some(function excerptHasCode(post) {
        return codeBlock.test(post.excerpt);
      })
    : codeBlock.test(page.content);
  if (hasCode) files.push('css/highlight.css');
  if (this.is_post() && page.toc !== false && /<h[2-4]\b/i.test(page.content)) {
    files.push('css/post-toc.css');
  }
  if (page.layout === 'projects') files.push('css/projects.css');
  return files.map(readCompressedStyle).join('');
});

// 构建期直接内联主题内的小型 SVG 图标，消除页眉与页脚的多余 HTTP 请求
hexo.extend.helper.register('inline_svg', function inlineSvg(assetPath, attrs) {
  const normalizedPath = (assetPath || '').replace(/^\/+/, '');
  const filePath = path.join(getThemeSourceDir(), normalizedPath);
  const stat = fs.statSync(filePath);
  const attrsKey = attrs ? JSON.stringify(attrs) : '';
  const cacheKey = `${filePath}|${attrsKey}`;
  const cached = inlineSvgCache.get(cacheKey);

  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.svg;
  }

  const rawSvg = fs.readFileSync(filePath, 'utf8');
  const svg = cleanAndPatchSvg(rawSvg, attrs);
  inlineSvgCache.set(cacheKey, {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    svg
  });

  return svg;
});

/**
 * 构建 Live2D 运行期配置并解析模型核心资源清单，供前端在首帧绘制后并行预热（不阻塞 <head> 首屏）
 */
hexo.extend.helper.register('live2d_config', function live2dConfig() {
  const live2d = this.theme.live2d || {};
  if (!live2d.enable || !live2d.script) return live2d;

  const isLocal = (target) => /^\//.test(target);
  const toUrl = (target) => (isLocal(target) ? this.url_for(target.replace(/^\//, '')) : target);
  // 预加载的资源类型与组件最终发起的请求保持一致。
  const preload = [];

  if (path.posix.basename(live2d.script) === 'L2Dwidget.min.js') {
    const chunkPath = path.posix.join(path.posix.dirname(live2d.script), 'L2Dwidget.0.min.js');
    preload.push({ as: 'script', href: toUrl(chunkPath) });
  }

  if (live2d.model && isLocal(live2d.model)) {
    const modelFile = path.join(hexo.source_dir, live2d.model.replace(/^\/+/, ''));
    if (fs.existsSync(modelFile)) {
      const stat = fs.statSync(modelFile);
      const cached = live2dModelCache.get(modelFile);
      let model = null;

      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        model = cached.model;
      } else {
        try {
          model = JSON.parse(fs.readFileSync(modelFile, 'utf8'));
          live2dModelCache.set(modelFile, { mtimeMs: stat.mtimeMs, size: stat.size, model });
        } catch (error) {
          hexo.log.warn(`[live2d] 解析模型清单失败: ${live2d.model}`);
        }
      }

      if (model && typeof model === 'object') {
        const modelDir = path.posix.dirname(live2d.model);
        const resolveModelUrl = (rel) => this.url_for(path.posix.join(modelDir, rel).replace(/^\/+/, ''));

        preload.push({ as: 'fetch', href: toUrl(live2d.model) });
        if (model.model) preload.push({ as: 'fetch', href: resolveModelUrl(model.model) });
        if (model.pose) preload.push({ as: 'fetch', href: resolveModelUrl(model.pose) });
        if (model.motions && Array.isArray(model.motions.idle) && model.motions.idle[0] && model.motions.idle[0].file) {
          preload.push({ as: 'fetch', href: resolveModelUrl(model.motions.idle[0].file) });
        }
        if (Array.isArray(model.textures)) {
          for (let i = 0; i < model.textures.length; i += 1) {
            preload.push({ as: 'image', href: resolveModelUrl(model.textures[i]) });
          }
        }
      }
    }
  }

  return Object.assign({}, live2d, { preload });
});

// 读取 Hexo 实际生成的标签页，直接复用排序、标题和日期格式，不从首页反推列表。
hexo.extend.filter.register('after_generate', async function prepareTagPages() {
  tagPages.clear();
  const perPage = hexo.config.tag_generator.per_page;
  for (const tag of hexo.locals.get('tags').toArray()) {
    if (!tag.length || (perPage > 0 && tag.length > perPage)) continue;

    const stream = hexo.route.get(tag.path);
    if (!stream) continue;
    let html = '';
    for await (const chunk of stream.setEncoding('utf8')) html += chunk;

    // 只缓存无分页的标准标签列表，复杂页面仍按原链接访问。
    const main = html.match(/<main class="container">[\s\S]*?<\/main>/);
    if (!main || !main[0].includes('class="archive tag-archive"') || html.includes('class="paginator"')) continue;
    const head = html.slice(0, html.indexOf('</head>'));
    const meta = head.match(/<title>[\s\S]*?<\/title>|<meta (?:name="description"|property="og:(?:title|description|url)")[^>]*>/g);
    if (!meta) continue;
    const content = meta.join('') + main[0];
    if (Buffer.byteLength(content) <= TAG_PAGE_BUDGET) tagPages.set(tag.path, content);
  }
});

// 只为当前页中实际出现的标签分配预算。超限时跳过整项，后续小标签仍可利用剩余空间。
hexo.extend.helper.register('inline_tag_pages', function inlineTagPages() {
  if (!this.is_home() && !this.is_post()) return '';
  const posts = this.is_home() ? this.page.posts.toArray() : [this.page];
  const seen = new Set();
  let remaining = TAG_PAGE_BUDGET;
  let html = '';
  for (const post of posts) {
    for (const tag of post.tags.toArray()) {
      if (seen.has(tag.path) || !tagPages.has(tag.path)) continue;
      seen.add(tag.path);
      const href = escapeAttrValue(this.url_for(tag.path));
      const template = '<template data-pjax-tag="' + href + '">' + tagPages.get(tag.path) + '</template>';
      const bytes = Buffer.byteLength(template);
      if (bytes > remaining) continue;
      html += template;
      remaining -= bytes;
    }
  }
  return html;
});

// 让独立样式地址与页面使用相同的压缩内容。
hexo.extend.filter.register('after_generate', function compressThemeCss() {
  for (const assetPath of ['css/theme.css', 'css/highlight.css', 'css/post-toc.css', 'css/projects.css']) {
    hexo.route.set(assetPath, readCompressedStyle(assetPath));
  }
});
