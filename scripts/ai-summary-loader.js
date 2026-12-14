'use strict';

const fs = require('fs');
const path = require('path');

const CACHE_FILE = path.join(hexo.base_dir, 'ai-summaries.json');

let cachedMtimeMs = -1;
let cachedIndex = { exact: new Map(), basename: new Map(), size: 0 };
let warnedMissing = false;
let warnedInvalid = false;

/**
 * 统一路径分隔符为正斜杠
 * @param {string} value 原始路径
 * @returns {string} 标准化路径
 */
function normalizePath(value) {
  return (value || '').replace(/\\/g, '/');
}

/**
 * 提取合法的非空摘要文本
 * @param {{ summary?: string } | null} entry 摘要缓存条目
 * @returns {string} 清理后的摘要文本
 */
function resolveSummary(entry) {
  if (!entry || typeof entry.summary !== 'string') return '';
  return entry.summary.trim();
}

/**
 * 为摘要条目一次性建立精确路径与文件名两个 O(1) 哈希索引
 * @param {Record<string, { summary?: string }>} items 原始摘要字典
 * @returns {{ exact: Map<string, string>, basename: Map<string, string>, size: number }} 内存索引
 */
function buildSummaryIndex(items) {
  const exact = new Map();
  const basename = new Map();

  for (const [key, entry] of Object.entries(items)) {
    const summary = resolveSummary(entry);
    if (!summary) continue;

    const normalizedKey = normalizePath(key);
    exact.set(normalizedKey, summary);

    const base = path.posix.basename(normalizedKey);
    if (base && !basename.has(base)) {
      basename.set(base, summary);
    }
  }

  return { exact, basename, size: exact.size };
}

/**
 * 按文件修改时间缓存读取 ai-summaries.json 并返回哈希索引
 * @returns {{ exact: Map<string, string>, basename: Map<string, string>, size: number }} 摘要索引
 */
function readCacheIndex() {
  if (!fs.existsSync(CACHE_FILE)) {
    if (!warnedMissing) {
      hexo.log.info('[ai-summary] 未找到 ai-summaries.json，将跳过摘要注入。');
      warnedMissing = true;
    }
    cachedIndex = { exact: new Map(), basename: new Map(), size: 0 };
    cachedMtimeMs = -1;
    return cachedIndex;
  }

  const stat = fs.statSync(CACHE_FILE);
  if (stat.mtimeMs === cachedMtimeMs) {
    return cachedIndex;
  }

  cachedMtimeMs = stat.mtimeMs;

  try {
    const parsed = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    const items = parsed && typeof parsed === 'object' ? parsed.items : null;
    cachedIndex = items && typeof items === 'object'
      ? buildSummaryIndex(items)
      : { exact: new Map(), basename: new Map(), size: 0 };
    warnedInvalid = false;
  } catch (error) {
    cachedIndex = { exact: new Map(), basename: new Map(), size: 0 };
    if (!warnedInvalid) {
      hexo.log.warn(`[ai-summary] 读取 ai-summaries.json 失败: ${error.message}`);
      warnedInvalid = true;
    }
  }

  return cachedIndex;
}

/**
 * 通过 O(1) 索引按文章源路径匹配对应 AI 摘要
 * @param {{ exact: Map<string, string>, basename: Map<string, string> }} index 摘要索引
 * @param {string} sourcePath 文章路径
 * @returns {string} 匹配到的摘要文本
 */
function getSummaryBySource(index, sourcePath) {
  if (!sourcePath || !index || !index.size) return '';

  const normalized = normalizePath(sourcePath);
  const candidates = [
    normalized,
    normalized.replace(/^source\//, ''),
    normalized.replace(/^.*\/source\//, ''),
    normalized.startsWith('_posts/') ? normalized : `_posts/${normalized}`
  ];

  for (let i = 0; i < candidates.length; i += 1) {
    const summary = index.exact.get(candidates[i]);
    if (summary) return summary;
  }

  const base = path.posix.basename(normalized);
  return index.basename.get(base) || '';
}

/**
 * 将匹配到的 AI 摘要写入 Hexo 文章对象
 * @param {Object} data Hexo 文章数据对象
 * @param {string} summary 摘要正文
 */
function assignSummary(data, summary) {
  if (!summary) return;
  data.ai_summary = summary;
  if (typeof data.set === 'function') {
    try {
      data.set('ai_summary', summary);
    } catch (error) {
    }
  }
}

hexo.extend.filter.register('before_post_render', function beforePostRender(data) {
  if (!data || data.layout !== 'post') return data;
  if (typeof data.ai_summary === 'string' && data.ai_summary.trim()) return data;

  const index = readCacheIndex();
  const summary = getSummaryBySource(index, data.source || data.full_source || data.path);
  assignSummary(data, summary);

  return data;
});

hexo.extend.filter.register('before_generate', function beforeGenerate() {
  const index = readCacheIndex();
  if (!index || index.size === 0) return;

  const posts = hexo.locals.get('posts');
  if (!posts || typeof posts.each !== 'function') return;

  posts.each(function attachSummary(post) {
    if (!post) return;
    if (typeof post.ai_summary === 'string' && post.ai_summary.trim()) return;
    const summary = getSummaryBySource(index, post.source || post.full_source || post.path);
    assignSummary(post, summary);
  });
});
