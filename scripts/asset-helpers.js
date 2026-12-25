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
// 本地 WebP 衍生图磁盘缓存目录与版本标识（规则变化时递增版本号自动失效旧缓存）
const WEBP_CACHE_DIR = path.join(hexo.base_dir, '.cache', 'webp');
const WEBP_CACHE_VERSION = 2;
const WEBP_CONCURRENCY = 3;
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
 * 清理 SVG 源码中的 XML 声明、DOCTYPE、注释、编辑器冗余属性与过长小数坐标，并覆写根标签属性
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
    .replace(/\s(?:t|p-id|version|xmlns:xlink|enable-background|xml:space)="[^"]*"/gi, '')
    .replace(/\sid="Layer_\d+"/gi, '')
    .replace(/\bd="([^"]+)"/g, function simplifyPath(match, dVal) {
      // 将 2 位以上小数温和收敛至 1 位小数，在不损失图标清晰度的前提下显著压缩路径体积
      const compact = dVal.replace(/(\d+\.\d)\d+/g, '$1').replace(/\s+/g, ' ').trim();
      return 'd="' + compact + '"';
    })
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

// 按页面类型精准按需内联页面独有样式，统一跟随页面快照切换。
hexo.extend.helper.register('inline_page_styles', function inlinePageStyles() {
  const page = this.page;
  const files = [];
  const codeBlock = /<pre\b|<figure\b[^>]*\bhighlight\b/i;
  const isHome = this.is_home();
  const homePosts = isHome ? page.posts.toArray() : [];
  const hasHomeExcerpt = isHome && homePosts.some(function hasExcerpt(post) {
    return post.excerpt && post.excerpt.trim().length > 0;
  });
  const hasCode = isHome
    ? homePosts.some(function excerptHasCode(post) {
        return codeBlock.test(post.excerpt);
      })
    : codeBlock.test(page.content);
  if (this.is_post() || page.layout === 'page' || hasHomeExcerpt) {
    files.push('css/post.css');
  }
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
function versionedPath(file, suffix, data, tag) {
  const version = crypto.createHash('sha256').update(data).digest('hex').slice(0, 12);
  const label = tag ? '.' + tag : '';
  return file.slice(0, -suffix.length) + label + '.' + version;
}

/**
 * 编码单份无损 WebP（用于 Live2D 贴图，单次读入 Buffer 严格保持原始分辨率与像素无损）
 * @param {Buffer} inputBuf 源 PNG 字节缓冲
 * @param {number} size 源文件字节数
 * @returns {Promise<Buffer|null>} 更小的 WebP 字节或 null
 */
async function encodeLosslessWebp(inputBuf, size) {
  const image = sharp(inputBuf);
  const meta = await image.metadata();
  if (meta.depth !== 'uchar' || meta.hasProfile || meta.orientation > 1 || meta.pages > 1) return null;
  const bytes = await image.webp({ lossless: true, exact: true, effort: 5 }).toBuffer();
  if (bytes.length >= size) return null;
  return bytes;
}

/**
 * 为文章正文 PNG 编码响应式多档 WebP（760w / 1440w / 原尺寸无损），
 * 单次读取文件缓冲复用内存解码，大幅缩短构建耗时。
 * @param {Buffer} inputBuf 源 PNG 字节缓冲
 * @param {string} routeFile 相对 source 目录的路由路径
 * @param {number} size 源文件字节数
 * @returns {Promise<Object|null>} 多档资源描述或 null
 */
async function encodeArticleWebpVariants(inputBuf, routeFile, size) {
  const baseImage = sharp(inputBuf);
  const meta = await baseImage.metadata();
  if (!meta.width || meta.depth !== 'uchar' || meta.hasProfile || meta.orientation > 1 || meta.pages > 1) {
    return null;
  }

  const routeMap = new Map();
  const registerRoute = function registerDerivedRoute(bytes, tag) {
    const url = versionedPath(routeFile, '.png', bytes, tag) + '.webp';
    if (!routeMap.has(url)) routeMap.set(url, bytes);
    return url;
  };

  // 原尺寸无损 WebP：作为点击放大高清源与体积基准
  const losslessBuf = await baseImage.clone().webp({ lossless: true, exact: true, effort: 5 }).toBuffer();
  const hasLossless = losslessBuf.length < size;
  const losslessUrl = hasLossless ? registerRoute(losslessBuf, '') : null;

  const variants = [];
  const baseLimit = hasLossless ? losslessBuf.length : size;

  if (meta.width <= 760) {
    // 宽度本身已适配正文：直接取无损与高质量有损中的更小版本
    const q85Buf = await baseImage.clone().webp({ quality: 85, smartSubsample: true, effort: 4 }).toBuffer();
    if (q85Buf.length < baseLimit) {
      variants.push({ width: meta.width, url: registerRoute(q85Buf, meta.width + 'w'), bytes: q85Buf.length });
    } else if (losslessUrl) {
      variants.push({ width: meta.width, url: losslessUrl, bytes: losslessBuf.length });
    }
  } else {
    // 并行编码桌面大档与 760w 小档，复用同一内存输入
    const highWidth = Math.min(meta.width, 1440);
    const highPipeline = meta.width > 1440
      ? baseImage.clone().resize({ width: 1440, withoutEnlargement: true })
      : baseImage.clone();
    const lowPipeline = baseImage.clone().resize({ width: 760, withoutEnlargement: true });

    const [highBuf, lowBuf] = await Promise.all([
      highPipeline.webp({ quality: 85, smartSubsample: true, effort: 4 }).toBuffer(),
      lowPipeline.webp({ quality: 82, smartSubsample: true, effort: 4 }).toBuffer()
    ]);

    let highVariant = null;
    if (highBuf.length < baseLimit) {
      highVariant = { width: highWidth, url: registerRoute(highBuf, highWidth + 'w'), bytes: highBuf.length };
    } else if (losslessUrl) {
      highVariant = { width: meta.width, url: losslessUrl, bytes: losslessBuf.length };
    }

    const lowLimit = highVariant ? highVariant.bytes : baseLimit;
    if (lowBuf.length < lowLimit) {
      variants.push({ width: 760, url: registerRoute(lowBuf, '760w'), bytes: lowBuf.length });
    }

    if (highVariant) variants.push(highVariant);
  }

  if (!variants.length) return null;

  const largestVariant = variants[variants.length - 1];
  const zoomUrl = losslessUrl && (losslessUrl !== largestVariant.url) ? losslessUrl : null;

  const usedUrls = new Set(variants.map(function getUrl(item) { return item.url; }));
  if (zoomUrl) usedUrls.add(zoomUrl);
  const routes = [];
  for (const [url, bytes] of routeMap.entries()) {
    if (usedUrls.has(url)) routes.push({ url, bytes });
  }

  return {
    routes,
    variants,
    lowUrl: variants[0].url,
    zoomUrl,
    url: largestVariant.url
  };
}

/**
 * 计算单张源图在本地磁盘缓存中的元数据文件路径
 * @param {string} routeFile 相对 source 目录的路径
 * @param {string} signature 文件尺寸与修改时间签名
 * @returns {string} 缓存元数据 JSON 绝对路径
 */
function getWebpDiskCacheMetaPath(routeFile, signature) {
  const key = crypto.createHash('sha1').update(`${WEBP_CACHE_VERSION}|${routeFile}|${signature}`).digest('hex');
  return path.join(WEBP_CACHE_DIR, `${key}.json`);
}

/**
 * 尝试从本地磁盘缓存恢复已编码的 WebP 衍生资源，避免重启预览和重复构建重新编码
 * @param {string} routeFile 相对 source 目录的路径
 * @param {string} signature 文件签名
 * @returns {Object|null} 命中的缓存资源或 null
 */
function readWebpDiskCache(routeFile, signature) {
  try {
    const metaFile = getWebpDiskCacheMetaPath(routeFile, signature);
    if (!fs.existsSync(metaFile)) return null;
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    if (!meta || meta.signature !== signature || !Array.isArray(meta.routeFiles)) return null;

    const routes = [];
    for (let i = 0; i < meta.routeFiles.length; i += 1) {
      const item = meta.routeFiles[i];
      const binFile = path.join(WEBP_CACHE_DIR, item.cacheName);
      if (!fs.existsSync(binFile)) return null;
      routes.push({ url: item.url, bytes: fs.readFileSync(binFile) });
    }

    return {
      signature,
      url: meta.url || null,
      variants: meta.variants || null,
      lowUrl: meta.lowUrl || null,
      zoomUrl: meta.zoomUrl || null,
      routes
    };
  } catch (error) {
    return null;
  }
}

/**
 * 将编码完成的 WebP 衍生资源持久化到本地 .cache/webp/ 目录
 * @param {string} routeFile 相对 source 目录的路径
 * @param {string} signature 文件签名
 * @param {Object} asset 编码结果对象
 */
function writeWebpDiskCache(routeFile, signature, asset) {
  try {
    fs.mkdirSync(WEBP_CACHE_DIR, { recursive: true });
    const routeFiles = [];
    const routes = Array.isArray(asset.routes) ? asset.routes : [];
    for (let i = 0; i < routes.length; i += 1) {
      const cacheName = crypto.createHash('sha1').update(routes[i].url).digest('hex') + '.webp';
      fs.writeFileSync(path.join(WEBP_CACHE_DIR, cacheName), routes[i].bytes);
      routeFiles.push({ url: routes[i].url, cacheName });
    }
    const metaFile = getWebpDiskCacheMetaPath(routeFile, signature);
    fs.writeFileSync(metaFile, JSON.stringify({
      signature,
      url: asset.url || null,
      variants: asset.variants || null,
      lowUrl: asset.lowUrl || null,
      zoomUrl: asset.zoomUrl || null,
      routeFiles
    }));
  } catch (error) {
  }
}

/**
 * 以固定并发上限批量执行异步任务，加速冷构建同时控制内存峰值
 * @param {Array<T>} list 任务列表
 * @param {number} concurrency 最大并发数
 * @param {(item: T) => Promise<void>} worker 单个处理函数
 * @template T
 */
async function runBoundedPool(list, concurrency, worker) {
  if (!list.length) return;
  let index = 0;
  const count = Math.min(concurrency, list.length);
  const workers = Array.from({ length: count }, async function runWorker() {
    while (index < list.length) {
      const current = list[index];
      index += 1;
      await worker(current);
    }
  });
  await Promise.all(workers);
}

// 在标签页和其他模板渲染之前准备派生资源，结合磁盘缓存与有界并发大幅提速构建。
hexo.extend.filter.register('after_generate', async function prepareWebpAssets() {
  const files = hexo.route.list().filter(function isLocalPng(file) {
    return /^(?:images|live2d)\/.+\.png$/i.test(file);
  });
  const current = new Set(files);
  for (const key of webpAssets.keys()) {
    if (!current.has(key)) webpAssets.delete(key);
  }

  await runBoundedPool(files, WEBP_CONCURRENCY, async function processPngFile(file) {
    const source = path.join(hexo.source_dir, file);
    if (!fs.existsSync(source)) return;
    const stat = fs.statSync(source);
    const signature = stat.size + ':' + stat.mtimeMs;
    let asset = webpAssets.get(file);

    if (!asset || asset.signature !== signature) {
      asset = readWebpDiskCache(file, signature);
      if (!asset) {
        const inputBuf = fs.readFileSync(source);
        if (file.startsWith('live2d/')) {
          const bytes = await encodeLosslessWebp(inputBuf, stat.size);
          const url = bytes ? versionedPath(file, '.png', bytes, '') + '.webp' : null;
          asset = { signature, url, routes: url ? [{ url, bytes }] : [] };
        } else {
          const result = await encodeArticleWebpVariants(inputBuf, file, stat.size);
          asset = result ? Object.assign({ signature }, result) : { signature, url: null, routes: [] };
        }
        writeWebpDiskCache(file, signature, asset);
      }
      webpAssets.set(file, asset);
    }

    if (asset.routes && asset.routes.length) {
      for (let i = 0; i < asset.routes.length; i += 1) {
        hexo.route.set(asset.routes[i].url, asset.routes[i].bytes);
      }
    }
  });

  // 静态生成器会先枚举路由，必须在渲染任何页面前注册模型清单。
  preparedModel = prepareModel(hexo.theme.config.live2d);
}, 3);

// 替换正文中的本地静态 PNG 为响应式 <picture>，保留原图路径与点击放大高清源。
hexo.extend.helper.register('article_images', function articleImages(html) {
  if (!html) return '';
  const elements = /<(picture|pre|code|script|style)\b[^>]*>[\s\S]*?<\/\1>|<img\b[^>]*>/gi;
  const context = this;
  return html.replace(elements, function renderImage(tag, protectedTag) {
    if (protectedTag) return tag;
    // 旧 Hexo 缓存的首图带有自动生成的高优先级，统一交给浏览器根据视口加载。
    let img = tag.replace(/\sfetchpriority="high"/i, '').replace(/^<img\b(?![^>]*\sloading=)/i, '<img loading="lazy"');
    const src = img.match(/\ssrc=["']\/(images\/[^"'?#]+\.png)["']/i);
    if (!src || /\ssrcset=/i.test(img)) return img;
    const asset = webpAssets.get(src[1]);
    if (!asset || !asset.variants || !asset.variants.length) return img;

    const hasMultiVariants = asset.variants.length > 1;
    const srcset = hasMultiVariants
      ? asset.variants.map(function formatCandidate(item) {
          return escapeAttrValue(context.url_for(item.url)) + ' ' + item.width + 'w';
        }).join(', ')
      : escapeAttrValue(context.url_for(asset.variants[0].url));
    const lowSrc = escapeAttrValue(context.url_for(asset.lowUrl));

    // 将原尺寸无损 WebP 存到 data-hd-src，由前端在放大动画完成后非阻塞替换为高清图
    // 避开 medium-zoom 原生 data-zoom-src 在弱网下等待原图导致居中动画卡死的问题
    if (asset.zoomUrl && !/\sdata-hd-src=/i.test(img)) {
      const zoomSrc = escapeAttrValue(context.url_for(asset.zoomUrl));
      img = img.replace(/(\/?)>$/, ' data-hd-src="' + zoomSrc + '"$1>');
    }

    const sizesAttr = hasMultiVariants ? ' sizes="(max-width: 820px) 90vw, 720px"' : '';
    const lowAttr = hasMultiVariants ? ' data-low-src="' + lowSrc + '"' : '';
    return '<picture><source type="image/webp" srcset="' + srcset + '"' + sizesAttr + lowAttr + '>' + img + '</picture>';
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
  for (const assetPath of ['css/theme.css', 'css/post.css', 'css/highlight.css', 'css/post-toc.css', 'css/projects.css']) {
    hexo.route.set(assetPath, readCompressedStyle(assetPath));
  }
});
