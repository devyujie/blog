'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const assetVersions = new Map();
const inlineStyleCache = new Map();
const inlineSvgCache = new Map();
let preparedModel = null;
const webpAssets = new Map();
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

// 派生文件名跟随文件内容变化，原始 PNG 和旧模型清单继续保留原路径。
function versionedPath(file, suffix, data) {
  const version = crypto.createHash('sha256').update(data).digest('hex').slice(0, 12);
  return file.slice(0, -suffix.length) + '.' + version;
}

// 只处理静态 8 位 PNG。方向 1 是正常朝向，需旋转、带颜色配置或动画的图片沿用原件。
async function encodeWebp(file, size) {
  const image = sharp(file);
  const meta = await image.metadata();
  if (meta.depth !== 'uchar' || meta.hasProfile || meta.orientation > 1 || meta.pages > 1) return null;
  const bytes = await image.webp({ lossless: true, exact: true, effort: 5 }).toBuffer();
  if (bytes.length >= size) return null;
  return bytes;
}

// 在标签页和其他模板渲染之前准备派生资源，串行编码控制大图的内存峰值。
hexo.extend.filter.register('after_generate', async function prepareWebpAssets() {
  const files = hexo.route.list().filter(function isLocalPng(file) {
    return /^(?:images|live2d)\/.+\.png$/i.test(file);
  });
  const current = new Set(files);
  for (const key of webpAssets.keys()) {
    if (!current.has(key)) webpAssets.delete(key);
  }
  for (const file of files) {
    const source = path.join(hexo.source_dir, file);
    if (!fs.existsSync(source)) continue;
    const stat = fs.statSync(source);
    const signature = stat.size + ':' + stat.mtimeMs;
    let asset = webpAssets.get(file);
    if (!asset || asset.signature !== signature) {
      const bytes = await encodeWebp(source, stat.size);
      const url = bytes && versionedPath(file, '.png', bytes) + '.webp';
      asset = { signature, bytes, url };
      webpAssets.set(file, asset);
    }
    if (asset.url) hexo.route.set(asset.url, asset.bytes);
  }

  // 静态生成器会先枚举路由，必须在渲染任何页面前注册模型清单。
  preparedModel = prepareModel(hexo.theme.config.live2d);
}, 3);

// 只替换正文中的本地静态图片，保留原图链接、尺寸和已有的 picture、代码示例。
hexo.extend.helper.register('article_images', function articleImages(html) {
  if (!html) return '';
  const elements = /<(picture|pre|code|script|style)\b[^>]*>[\s\S]*?<\/\1>|<img\b[^>]*>/gi;
  const context = this;
  return html.replace(elements, function renderImage(tag, protectedTag) {
    if (protectedTag) return tag;
    // 旧 Hexo 缓存的首图带有自动生成的高优先级，统一交给浏览器根据视口加载。
    const img = tag.replace(/\sfetchpriority="high"/i, '').replace(/^<img\b(?![^>]*\sloading=)/i, '<img loading="lazy"');
    const src = img.match(/\ssrc=["']\/(images\/[^"'?#]+\.png)["']/i);
    if (!src || /\ssrcset=/i.test(img)) return img;
    const asset = webpAssets.get(src[1]);
    if (!asset || !asset.url) return img;
    const webp = escapeAttrValue(context.url_for(asset.url));
    return '<picture><source type="image/webp" srcset="' + webp + '">' + img + '</picture>';
  });
});

// 清单放在原模型目录中，确保动作、姿势和模型二进制文件的相对路径不变。
function prepareModel(options) {
  if (!options?.enable || !options.model?.startsWith('/')) return null;
  const file = options.model.slice(1);
  const dir = path.posix.dirname(file);
  const model = JSON.parse(fs.readFileSync(path.join(hexo.source_dir, file), 'utf8'));
  let changed = false;
  model.textures = model.textures.map(function texturePath(texture) {
    const asset = webpAssets.get(path.posix.join(dir, texture));
    if (!asset?.url) return texture;
    changed = true;
    return path.posix.relative(dir, asset.url);
  });

  let route = file;
  if (changed) {
    const data = JSON.stringify(model);
    route = versionedPath(file, '.model.json', data) + '.model.json';
    hexo.route.set(route, data);
  }
  return { route, model, dir };
}

// 模型预热与实际渲染共用一份清单，避免同时下载原图和 WebP。
hexo.extend.helper.register('live2d_config', function live2dConfig() {
  const options = this.theme.live2d;
  if (!options?.enable || !options.script) return options;
  const preload = [];
  if (path.posix.basename(options.script) === 'L2Dwidget.min.js') {
    const chunk = path.posix.join(path.posix.dirname(options.script), 'L2Dwidget.0.min.js');
    preload.push({ as: 'script', href: this.url_for(chunk) });
  }
  if (!preparedModel) return { ...options, preload };

  const { model, route, dir } = preparedModel;
  const modelUrl = this.url_for(route);
  preload.push({ as: 'fetch', href: modelUrl });
  for (const file of [model.model, model.pose, model.motions?.idle?.[0]?.file]) {
    if (file) preload.push({ as: 'fetch', href: this.url_for(path.posix.join(dir, file)) });
  }
  for (const texture of model.textures) {
    preload.push({ as: 'image', href: this.url_for(path.posix.join(dir, texture)) });
  }
  return { ...options, model: modelUrl, preload };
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
