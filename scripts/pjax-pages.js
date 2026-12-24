'use strict';

const { parse, serializeOuter } = require('parse5');

// 只保留切页时需要更新的元信息，公共导航、图标和脚本由首次进入的页面持有。
const pageMeta = new Set([
  'description', 'og:title', 'og:description', 'og:url',
  'article:published_time', 'article:modified_time'
]);

// 读取解析后的 HTML 属性，避免受属性顺序和引号形式影响。
function attribute(node, name) {
  return node.attrs?.find(function matches(attr) {
    return attr.name === name;
  })?.value;
}

// 按主题的直接子节点定位页面结构，避免误取正文中的同名元素。
function child(parent, tag) {
  return parent.childNodes.find(function matches(node) {
    return node.tagName === tag;
  });
}

// 保留标题、SEO 元信息和页面独有样式，切换时与完整页面共用相同解析逻辑。
function isPageHead(node) {
  if (node.tagName === 'title') return true;
  if (node.tagName === 'style') return attribute(node, 'id') === 'page-inline-css';
  if (node.tagName !== 'meta') return false;
  return pageMeta.has(attribute(node, 'name') || attribute(node, 'property'));
}

// 从最终 HTML 提取内容。分页、标签模板和正文保留，版权区沿用当前页面的节点。
async function renderPageData(file) {
  let html = '';
  for await (const chunk of hexo.route.get(file).setEncoding('utf8')) html += chunk;
  const root = child(parse(html), 'html');
  const head = child(root, 'head').childNodes.filter(isPageHead);
  const wrap = child(root, 'body').childNodes.find(function isWrapper(node) {
    return node.tagName === 'div' && attribute(node, 'class') === 'wrap';
  });
  const swup = wrap.childNodes.find(function isContainer(node) {
    return attribute(node, 'id') === 'swup';
  });
  const footer = child(swup, 'footer');
  footer.childNodes = footer.childNodes.filter(function keepPageFooter(node) {
    return attribute(node, 'class') !== 'copyright';
  });
  const content = [...head, swup].map(function serialize(node) {
    return serializeOuter(node);
  }).join('');
  return JSON.stringify({ html: content });
}

// 在模板、无损图片和标签页准备完毕后为目录页注册数据路由，直达地址保持完整 HTML。
hexo.extend.filter.register('after_generate', function registerPageData() {
  for (const file of hexo.route.list()) {
    if (!/(^|\/)index\.html$/.test(file)) continue;
    const target = 'pjax/' + file.replace(/\.html$/, '.json');
    hexo.route.set(target, function loadPageData() {
      return renderPageData(file);
    });
  }
}, 20);
