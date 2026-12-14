'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const assetVersions = new Map();
const inlineStyleCache = { signature: '', css: '' };
const inlineSvgCache = new Map();
const live2dModelCache = new Map();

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

// 构建期合并并压缩核心 CSS，直接内联到 <head> 消除首屏样式网络往返
hexo.extend.helper.register('inline_styles', function inlineStyles() {
  const themeSourceDir = getThemeSourceDir();
  const files = [];
  const sigParts = [];

  for (let i = 0; i < INLINE_STYLE_FILES.length; i += 1) {
    const filePath = path.join(themeSourceDir, INLINE_STYLE_FILES[i]);
    const stat = fs.statSync(filePath);
    files.push(filePath);
    sigParts.push(`${filePath}:${stat.mtimeMs}:${stat.size}`);
  }

  const signature = sigParts.join('|');
  if (inlineStyleCache.signature === signature && inlineStyleCache.css) {
    return inlineStyleCache.css;
  }

  const merged = files
    .map((filePath) => fs.readFileSync(filePath, 'utf8'))
    .join('\n');
  const minified = minifyCss(merged);

  inlineStyleCache.signature = signature;
  inlineStyleCache.css = minified;
  return minified;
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
  const fetchUrls = [];
  const imageUrls = [];

  if (path.posix.basename(live2d.script) === 'L2Dwidget.min.js') {
    const chunkPath = path.posix.join(path.posix.dirname(live2d.script), 'L2Dwidget.0.min.js');
    fetchUrls.push(toUrl(chunkPath));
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

        fetchUrls.push(toUrl(live2d.model));
        if (model.model) fetchUrls.push(resolveModelUrl(model.model));
        if (model.pose) fetchUrls.push(resolveModelUrl(model.pose));
        if (model.motions && Array.isArray(model.motions.idle) && model.motions.idle[0] && model.motions.idle[0].file) {
          fetchUrls.push(resolveModelUrl(model.motions.idle[0].file));
        }
        if (Array.isArray(model.textures)) {
          for (let i = 0; i < model.textures.length; i += 1) {
            imageUrls.push(resolveModelUrl(model.textures[i]));
          }
        }
      }
    }
  }

  return Object.assign({}, live2d, {
    preload: {
      fetch: fetchUrls,
      images: imageUrls
    }
  });
});

// 构建期同步压缩 theme.css 路由输出，供任何外部直访样式地址使用
hexo.extend.filter.register('after_generate', function compressThemeCss() {
  const cssFile = path.join(getThemeSourceDir(), 'css', 'theme.css');
  if (!fs.existsSync(cssFile)) return;
  const rawCss = fs.readFileSync(cssFile, 'utf8');
  hexo.route.set('css/theme.css', minifyCss(rawCss));
});
