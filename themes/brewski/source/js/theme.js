var __scrollHandlers = []
var __scrollListenerBound = false
var __scrollTicking = false
var __cachedHeaderHeight = -1
var __themeAssets = window.__themeAssets || {}
var __live2dOptions = __themeAssets.live2d || {}
var __postTocCleanup = null
var __giscusObserver = null
var __pjaxBound = false
var __pjaxLoading = false
var __pjaxNavigationId = 0
var __pjaxCurrentPath = null
var __pjaxCache = new Map()
var __pjaxCacheLimit = 24
var __pjaxCacheTtlMs = 30 * 60 * 1000
var __pjaxWarmLimit = 3
var __pjaxNavigationTimeoutMs = 12000
var __pjaxLoadingTimer = null
var __pjaxPrefetchBound = false
var __pjaxHoverTimer = null
var __pjaxInFlight = {}
var __vercountScriptId = 'vercount-script'
var __vercountScriptSrc = 'https://events.vercount.one/js'
var __vercountPvObserver = null
var __vercountPvTimers = []
var __vercountIdleCancel = null
var __wxPopoverBound = false
var __imagePreviewBound = false
var __mediumZoomPromise = null

/**
 * 安排低优先级空闲任务，返回可用于取消该任务的句柄函数
 * @param {Function} callback 需要延迟执行的回调函数
 * @param {number} timeoutMs requestIdleCallback 的最长等待时间
 * @param {number} fallbackMs 不支持 requestIdleCallback 时的 setTimeout 延迟
 * @returns {Function} 取消任务的函数
 */
function scheduleIdle(callback, timeoutMs, fallbackMs) {
    if (typeof window.requestIdleCallback === 'function') {
        var idleId = window.requestIdleCallback(callback, { timeout: timeoutMs || 1500 })
        return function cancelIdle() {
            if (typeof window.cancelIdleCallback === 'function') {
                window.cancelIdleCallback(idleId)
            }
        }
    }
    var timerId = window.setTimeout(callback, fallbackMs || 200)
    return function cancelTimeout() {
        window.clearTimeout(timerId)
    }
}

/**
 * 等待页面 load 完成后再执行回调，避免非关键任务抢占首屏资源
 * @param {Function} callback 页面加载完成后的回调
 */
function runAfterWindowLoad(callback) {
    if (document.readyState === 'complete') {
        callback()
        return
    }
    window.addEventListener('load', callback, { once: true })
}

/**
 * 读取并缓存顶栏高度，避免滚动和跳转过程中重复触发布局回流
 * @param {boolean} forceRefresh 是否强制重新测量
 * @returns {number} 顶栏像素高度
 */
function getHeaderHeight(forceRefresh) {
    if (!forceRefresh && __cachedHeaderHeight >= 0) {
        return __cachedHeaderHeight
    }
    var header = document.querySelector('.site-header')
    __cachedHeaderHeight = header ? header.getBoundingClientRect().height : 0
    return __cachedHeaderHeight
}

/**
 * 判断当前网络和设备条件是否允许执行后台预取与装饰性资源加载
 * @returns {boolean} 是否适合预取
 */
function shouldPrefetchPjax() {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return false
    if (typeof navigator === 'undefined') return true
    if (navigator.onLine === false) return false

    var connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection
    if (!connection) return true
    if (connection.saveData) return false

    var effectiveType = (connection.effectiveType || '').toLowerCase()
    if (effectiveType === 'slow-2g' || effectiveType === '2g') return false

    if (typeof navigator.deviceMemory === 'number' && navigator.deviceMemory > 0 && navigator.deviceMemory < 2) {
        return false
    }

    return true
}

/**
 * 延迟到主线程空闲后注入 Vercount 阅读量脚本，避免争抢首屏带宽
 */
function initVercount() {
    if (typeof __vercountIdleCancel === 'function') {
        __vercountIdleCancel()
        __vercountIdleCancel = null
    }

    var hasCounter = document.getElementById('vercount_value_page_pv') ||
        document.getElementById('vercount_value_site_pv') ||
        document.getElementById('vercount_value_site_uv')
    if (!hasCounter) return

    __vercountIdleCancel = scheduleIdle(function loadVercountScript() {
        __vercountIdleCancel = null
        var existed = document.getElementById(__vercountScriptId)
        if (existed && existed.parentNode) {
            existed.parentNode.removeChild(existed)
        }

        var script = document.createElement('script')
        script.id = __vercountScriptId
        script.defer = true
        script.src = __vercountScriptSrc
        document.head.appendChild(script)
    }, 1500, 300)
}

/**
 * 清理 Vercount 阅读量检测残留定时器
 */
function clearVercountPvTimers() {
    if (!__vercountPvTimers.length) return
    for (var i = 0; i < __vercountPvTimers.length; i += 1) {
        window.clearTimeout(__vercountPvTimers[i])
    }
    __vercountPvTimers = []
}

/**
 * 解析阅读量文本中的正整数
 * @param {string} raw 原始数字文本
 * @returns {number} 合法整数或 NaN
 */
function parseVercountPvValue(raw) {
    var text = (raw || '').trim()
    if (!text) return NaN
    var normalized = text.replace(/,/g, '')
    if (!/^\d+$/.test(normalized)) return NaN
    return parseInt(normalized, 10)
}

/**
 * 监听阅读量节点更新，数值有效后展示容器并立即释放观察器与定时器
 */
function initVercountVisibility() {
    var counter = document.getElementById('vercount_value_page_pv')
    var container = counter ? counter.closest('.post-pv') : null

    if (__vercountPvObserver) {
        __vercountPvObserver.disconnect()
        __vercountPvObserver = null
    }
    clearVercountPvTimers()

    if (!counter || !container) return

    var updateVisibility = function() {
        var value = parseVercountPvValue(counter.textContent)
        var hasData = Number.isFinite(value) && value > 0
        if (!hasData) return
        container.classList.add('is-ready')
        // 阅读量已就绪，立刻释放观察器与兜底定时器
        if (__vercountPvObserver) {
            __vercountPvObserver.disconnect()
            __vercountPvObserver = null
        }
        clearVercountPvTimers()
    }

    updateVisibility()
    if (container.classList.contains('is-ready')) return

    if (typeof window.MutationObserver === 'function') {
        __vercountPvObserver = new MutationObserver(updateVisibility)
        __vercountPvObserver.observe(counter, { childList: true, characterData: true, subtree: true })
    }

    var delays = [500, 1500, 3000]
    for (var i = 0; i < delays.length; i += 1) {
        __vercountPvTimers.push(window.setTimeout(updateVisibility, delays[i]))
    }
}

/**
 * 确保微信二维码触发器内部按需挂载了悬浮气泡与二维码图片
 * @param {Element} trigger 微信图标触发器元素
 */
function ensureWxQrcodePopover(trigger) {
    if (!trigger || trigger.querySelector('.wx-qrcode-popover')) return
    var src = trigger.getAttribute('data-wx-qrcode') || ''
    if (!src) return

    var popover = document.createElement('span')
    popover.className = 'wx-qrcode-popover'
    popover.setAttribute('role', 'tooltip')

    var image = document.createElement('img')
    image.src = src
    image.alt = '微信公众号二维码'
    image.width = 100
    image.height = 100
    image.decoding = 'async'
    image.className = 'wx-qrcode-tooltip-image'

    popover.appendChild(image)
    trigger.appendChild(popover)
}

/**
 * 关闭页面上所有已展开的微信二维码悬浮气泡
 * @param {Element} [exceptTrigger] 可选，保留不关闭的触发器
 */
function closeAllWxQrcodePopovers(exceptTrigger) {
    var opened = document.querySelectorAll('.wx-tooltip-trigger.is-open')
    for (var i = 0; i < opened.length; i += 1) {
        if (opened[i] === exceptTrigger) continue
        opened[i].classList.remove('is-open')
        opened[i].setAttribute('aria-expanded', 'false')
    }
}

/**
 * 使用全局事件委托管理微信二维码悬浮卡片，替代重型 Popper/Tippy 依赖
 */
function initWxQrcodePopover() {
    if (__wxPopoverBound) return

    var openPopover = function(trigger) {
        ensureWxQrcodePopover(trigger)
        trigger.classList.add('is-open')
        trigger.setAttribute('aria-expanded', 'true')
    }

    var closePopover = function(trigger) {
        trigger.classList.remove('is-open')
        trigger.setAttribute('aria-expanded', 'false')
    }

    document.addEventListener('pointerover', function(event) {
        if (event.pointerType && event.pointerType !== 'mouse') return
        var trigger = event.target && event.target.closest ? event.target.closest('.wx-tooltip-trigger[data-wx-qrcode]') : null
        if (!trigger) return
        openPopover(trigger)
    })

    document.addEventListener('pointerout', function(event) {
        if (event.pointerType && event.pointerType !== 'mouse') return
        var trigger = event.target && event.target.closest ? event.target.closest('.wx-tooltip-trigger[data-wx-qrcode]') : null
        if (!trigger) return
        if (event.relatedTarget && trigger.contains(event.relatedTarget)) return
        closePopover(trigger)
    })

    document.addEventListener('focusin', function(event) {
        var trigger = event.target && event.target.closest ? event.target.closest('.wx-tooltip-trigger[data-wx-qrcode]') : null
        if (!trigger) return
        openPopover(trigger)
    })

    document.addEventListener('focusout', function(event) {
        var trigger = event.target && event.target.closest ? event.target.closest('.wx-tooltip-trigger[data-wx-qrcode]') : null
        if (!trigger) return
        if (event.relatedTarget && trigger.contains(event.relatedTarget)) return
        closePopover(trigger)
    })

    document.addEventListener('click', function(event) {
        var trigger = event.target && event.target.closest ? event.target.closest('.wx-tooltip-trigger[data-wx-qrcode]') : null
        if (!trigger) {
            closeAllWxQrcodePopovers(null)
            return
        }
        event.preventDefault()
        var isOpen = trigger.classList.contains('is-open')
        closeAllWxQrcodePopovers(trigger)
        if (isOpen) {
            closePopover(trigger)
        } else {
            openPopover(trigger)
        }
    })

    document.addEventListener('keydown', function(event) {
        if (event.key === 'Escape') {
            closeAllWxQrcodePopovers(null)
        }
    })

    __wxPopoverBound = true
}

/**
 * 注册全局共享的被动滚动监听器，通过 requestAnimationFrame 合并同帧回调
 * @param {Function} handler 每帧滚动触发的处理函数
 * @returns {Function} 取消注册的函数
 */
function registerScrollHandler(handler) {
    if (typeof handler !== 'function') return function() {}
    __scrollHandlers.push(handler)
    if (!__scrollListenerBound) {
        window.addEventListener('scroll', function() {
            if (__scrollTicking) return
            __scrollTicking = true
            window.requestAnimationFrame(function() {
                __scrollTicking = false
                for (var i = 0; i < __scrollHandlers.length; i += 1) {
                    __scrollHandlers[i]()
                }
            })
        }, { passive: true })
        __scrollListenerBound = true
    }

    return function unregisterScrollHandler() {
        var index = __scrollHandlers.indexOf(handler)
        if (index === -1) return
        __scrollHandlers.splice(index, 1)
    }
}

/**
 * 规范化 URL 路径（去掉末尾 index.html 与多余斜杠）
 * @param {string} pathname 原始路径
 * @returns {string} 规范化路径
 */
function normalizePathname(pathname) {
    if (!pathname) return '/'
    var normalized = pathname.replace(/\/index\.html$/, '/')
    if (normalized.length > 1 && normalized.charAt(normalized.length - 1) === '/') {
        normalized = normalized.slice(0, -1)
    }
    return normalized || '/'
}

/**
 * 从链接地址提取路径部分
 * @param {string} href 目标链接
 * @returns {string} 路径名
 */
function extractPathname(href) {
    try {
        return new URL(href, window.location.origin).pathname || '/'
    } catch (err) {
        return href || '/'
    }
}

/**
 * 将相对或绝对地址解析为同源 HTTP(S) URL 对象，非同源返回 null
 * @param {string} href 目标链接
 * @returns {URL|null} 解析结果
 */
function createPjaxUrl(href) {
    var nextUrl = null
    try {
        nextUrl = new URL(href, window.location.href)
    } catch (err) {
        return null
    }
    if (!nextUrl) return null
    if (nextUrl.origin !== window.location.origin) return null
    if (nextUrl.protocol !== 'http:' && nextUrl.protocol !== 'https:') return null
    return nextUrl
}

/**
 * 生成用于路由比较的路径+查询串键值
 * @param {URL} url URL 对象
 * @returns {string} 路由键
 */
function getRouteKeyFromUrl(url) {
    if (!url) return '/'
    return normalizePathname(url.pathname || '/') + (url.search || '')
}

/**
 * 生成 PJAX LRU 缓存主键
 * @param {URL} url URL 对象
 * @returns {string} 缓存键
 */
function getPjaxCacheKey(url) {
    if (!url) return ''
    return url.origin + getRouteKeyFromUrl(url)
}

/**
 * 写入 PJAX LRU 缓存，超出容量时淘汰最早条目
 * @param {string} key 缓存键
 * @param {{ html?: string, doc?: Document|null, snapshot?: Object|null, at?: number }} entry 缓存条目
 */
function setPjaxCache(key, entry) {
    if (!key || !entry || (!entry.html && !entry.snapshot)) return
    entry.at = Date.now()
    if (__pjaxCache.has(key)) {
        __pjaxCache.delete(key)
    }
    __pjaxCache.set(key, entry)
    if (__pjaxCache.size <= __pjaxCacheLimit) return
    var firstKey = __pjaxCache.keys().next().value
    if (firstKey) {
        __pjaxCache.delete(firstKey)
    }
}

/**
 * 读取并刷新 PJAX 缓存命中项的 LRU 顺序
 * @param {URL} url 目标 URL
 * @returns {Object|null} 有效缓存项
 */
function getCachedPjaxEntry(url) {
    var key = getPjaxCacheKey(url)
    if (!key || !__pjaxCache.has(key)) return null
    var entry = __pjaxCache.get(key)
    if (!entry || (!entry.html && !entry.snapshot) || Date.now() - entry.at > __pjaxCacheTtlMs) {
        __pjaxCache.delete(key)
        return null
    }
    __pjaxCache.delete(key)
    __pjaxCache.set(key, entry)
    return entry
}

/**
 * 为当前页面创建轻量 DOM/Meta 快照并写入缓存，确保用户点击后退或返回首页时 0ms 秒开
 */
function cacheCurrentPageSnapshot() {
    var currentUrl = createPjaxUrl(window.location.href)
    if (!currentUrl) return
    var key = getPjaxCacheKey(currentUrl)
    if (!key || __pjaxCache.has(key)) return

    var root = document.getElementById('swup')
    var main = root ? root.querySelector('main.container') : null
    var footer = root ? root.querySelector('footer') : null
    if (!main || !footer) return

    // 移除可能已注入的评论区 iframe 与二维码弹出层，保持干净快照
    var footerClone = footer.cloneNode(true)
    var giscusBox = footerClone.querySelector('#giscus-container')
    if (giscusBox) {
        giscusBox.innerHTML = ''
        giscusBox.removeAttribute('data-loaded')
    }
    var openedPopovers = footerClone.querySelectorAll('.wx-qrcode-popover')
    for (var i = 0; i < openedPopovers.length; i += 1) {
        openedPopovers[i].parentNode.removeChild(openedPopovers[i])
    }

    var metaSelectors = [
        'meta[name="description"]',
        'meta[property="og:title"]',
        'meta[property="og:description"]',
        'meta[property="og:url"]',
        'meta[property="article:published_time"]',
        'meta[property="article:modified_time"]'
    ]
    var metas = {}
    for (var j = 0; j < metaSelectors.length; j += 1) {
        var selector = metaSelectors[j]
        var el = document.head.querySelector(selector)
        if (el) {
            metas[selector] = el.getAttribute('content') || ''
        }
    }

    setPjaxCache(key, {
        snapshot: {
            title: document.title,
            metas: metas,
            mainNode: main.cloneNode(true),
            footerNode: footerClone
        }
    })
}

/**
 * 解析 PJAX 拉取的 HTML：预先剥离 style/link/script，减少 DOMParser 解析耗时与内存占用
 * @param {string} html 原始页面 HTML
 * @returns {Document|null} 解析后的轻量文档
 */
function parsePjaxDocument(html) {
    try {
        var clean = html
            .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
            .replace(/<link\b[^>]*>/gi, '')
            .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
        return new DOMParser().parseFromString(clean, 'text/html')
    } catch (err) {
        return null
    }
}

/**
 * 在主线程空闲时预解析已拉取的 HTML，点击切换时省去同步解析耗时
 * @param {string} key 缓存键
 */
function preparePjaxEntry(key) {
    scheduleIdle(function parseEntryInIdle() {
        var entry = __pjaxCache.get(key)
        if (entry && entry.html && !entry.doc) {
            entry.doc = parsePjaxDocument(entry.html)
        }
    }, 2000, 80)
}

/**
 * 请求目标页 HTML 并复用同 URL 在途请求，防止预取与点击重复下载
 * @param {URL} url 目标 URL 对象
 * @returns {Promise<string>} HTML 文本 Promise
 */
function requestPjaxHtml(url) {
    var key = getPjaxCacheKey(url)
    if (__pjaxInFlight[key]) return __pjaxInFlight[key]

    var request = fetch(url.href, { credentials: 'same-origin' }).then(function(response) {
        if (!response.ok) {
            throw new Error('PJAX request failed: ' + response.status)
        }
        return response.text()
    }).then(function(html) {
        setPjaxCache(key, { html: html, doc: null })
        preparePjaxEntry(key)
        return html
    }).finally(function() {
        delete __pjaxInFlight[key]
    })

    __pjaxInFlight[key] = request
    return request
}

/**
 * 判断某个 <a> 链接是否符合 PJAX 拦截条件
 * @param {Element|null} link 链接元素
 * @returns {boolean} 是否可走 PJAX
 */
function isPjaxEligibleLink(link) {
    if (!link) return false
    if (link.hasAttribute('download')) return false

    var target = link.getAttribute('target')
    if (target && target !== '_self') return false
    if (link.hasAttribute('data-no-pjax')) return false

    var href = link.getAttribute('href')
    if (!href) return false
    if (href.indexOf('mailto:') === 0 || href.indexOf('tel:') === 0 || href.indexOf('javascript:') === 0) return false

    var nextUrl = createPjaxUrl(href)
    if (!nextUrl) return false

    var currentRouteKey = getRouteKeyFromUrl(new URL(window.location.href))
    var nextRouteKey = getRouteKeyFromUrl(nextUrl)
    if (currentRouteKey === nextRouteKey && nextUrl.hash) {
        return false
    }
    return true
}

/**
 * 按条件触发单个链接的 PJAX 后台预取
 * @param {string|URL} href 目标地址
 * @returns {boolean} 是否实际发起了新预取
 */
function prefetchPjaxUrl(href) {
    if (!shouldPrefetchPjax()) return false
    var url = typeof href === 'string' ? createPjaxUrl(href) : href
    if (!url) return false
    var key = getPjaxCacheKey(url)
    if (!key || __pjaxCache.has(key) || __pjaxInFlight[key]) return false

    requestPjaxHtml(url).catch(function() {})
    return true
}

/**
 * 根据当前路径更新顶栏导航项的激活态样式
 */
function updateNavActiveState() {
    var current = normalizePathname(window.location.pathname || '/')
    var links = document.querySelectorAll('.site-header .nav-list-link')
    if (!links || !links.length) return

    for (var i = 0; i < links.length; i += 1) {
        var link = links[i]
        var href = link.getAttribute('href') || '/'
        var path = normalizePathname(extractPathname(href))
        var isActive = false

        if (path === '/') {
            isActive = current === '/'
        } else if (path.indexOf('/archives') === 0) {
            isActive = current.indexOf('/archives') === 0
        } else {
            isActive = current.indexOf(path) === 0
        }

        link.classList.toggle('is-active', isActive)
    }
}

/**
 * 同步单个 meta 标签的内容
 * @param {string|null} nextContent 新内容，null 表示目标页无此标签
 * @param {string} selector meta 选择器
 * @param {boolean} removeIfMissing 目标页缺失时是否移除当前标签
 */
function syncMetaValue(nextContent, selector, removeIfMissing) {
    var currentMeta = document.head.querySelector(selector)

    if (nextContent === null) {
        if (removeIfMissing && currentMeta && currentMeta.parentNode) {
            currentMeta.parentNode.removeChild(currentMeta)
        }
        return
    }

    if (!currentMeta) {
        var match = selector.match(/meta\[(name|property)="([^"]+)"\]/)
        if (!match) return
        var created = document.createElement('meta')
        created.setAttribute(match[1], match[2])
        created.setAttribute('content', nextContent)
        document.head.appendChild(created)
        return
    }

    currentMeta.setAttribute('content', nextContent)
}

/**
 * 将解析后的新文档标题与 SEO meta 同步到当前页面 head
 * @param {Document} nextDoc 目标页面文档
 */
function syncDocumentHead(nextDoc) {
    if (!nextDoc || !nextDoc.head) return
    if (nextDoc.title) {
        document.title = nextDoc.title
    }

    var readMeta = function(selector) {
        var el = nextDoc.head.querySelector(selector)
        return el ? (el.getAttribute('content') || '') : null
    }

    syncMetaValue(readMeta('meta[name="description"]'), 'meta[name="description"]', false)
    syncMetaValue(readMeta('meta[property="og:title"]'), 'meta[property="og:title"]', false)
    syncMetaValue(readMeta('meta[property="og:description"]'), 'meta[property="og:description"]', false)
    syncMetaValue(readMeta('meta[property="og:url"]'), 'meta[property="og:url"]', false)
    syncMetaValue(readMeta('meta[property="article:published_time"]'), 'meta[property="article:published_time"]', true)
    syncMetaValue(readMeta('meta[property="article:modified_time"]'), 'meta[property="article:modified_time"]', true)
}

/**
 * 将缓存快照中的标题与 meta 同步到当前页面 head
 * @param {{ title: string, metas: Object }} snapshot 页面快照
 */
function syncSnapshotHead(snapshot) {
    if (!snapshot) return
    if (snapshot.title) {
        document.title = snapshot.title
    }

    var metas = snapshot.metas || {}
    var readVal = function(selector) {
        return Object.prototype.hasOwnProperty.call(metas, selector) ? metas[selector] : null
    }

    syncMetaValue(readVal('meta[name="description"]'), 'meta[name="description"]', false)
    syncMetaValue(readVal('meta[property="og:title"]'), 'meta[property="og:title"]', false)
    syncMetaValue(readVal('meta[property="og:description"]'), 'meta[property="og:description"]', false)
    syncMetaValue(readVal('meta[property="og:url"]'), 'meta[property="og:url"]', false)
    syncMetaValue(readVal('meta[property="article:published_time"]'), 'meta[property="article:published_time"]', true)
    syncMetaValue(readVal('meta[property="article:modified_time"]'), 'meta[property="article:modified_time"]', true)
}

/**
 * 判定点击事件是否应由 PJAX 接管
 * @param {Element|null} link 被点击的链接
 * @param {MouseEvent} event 点击事件对象
 * @returns {boolean} 是否拦截
 */
function shouldHandlePjaxLink(link, event) {
    if (!link) return false
    if (event.defaultPrevented) return false
    if (event.button !== 0) return false
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false
    if (!isPjaxEligibleLink(link)) return false

    var nextUrl = createPjaxUrl(link.getAttribute('href'))
    if (!nextUrl) return false

    var currentPath = normalizePathname(window.location.pathname || '/')
    var nextPath = normalizePathname(nextUrl.pathname || '/')
    if (currentPath === nextPath && nextUrl.hash) {
        return false
    }

    return true
}

/**
 * 滚动到指定 URL hash 对应的锚点元素（扣除固定顶栏高度）
 * @param {string} hash URL hash 字符串
 * @returns {boolean} 是否成功定位到目标元素
 */
function scrollToHash(hash) {
    if (!hash) return false
    var raw = hash.charAt(0) === '#' ? hash.slice(1) : hash
    if (!raw) return false

    var id = raw
    try {
        id = decodeURIComponent(raw)
    } catch (err) {
    }

    var target = document.getElementById(id)
    if (!target) return false

    var offset = getHeaderHeight(false)
    var top = target.getBoundingClientRect().top + (window.scrollY || document.documentElement.scrollTop || 0) - offset
    window.scrollTo(0, Math.max(0, Math.round(top)))
    return true
}

/**
 * 控制 PJAX 加载中视觉态（超过 120ms 才轻度降透明，避免瞬切闪烁）
 * @param {boolean} isLoading 是否处于加载态
 */
function setPjaxLoading(isLoading) {
    __pjaxLoading = !!isLoading
    var root = document.getElementById('swup')
    if (!root) return
    if (__pjaxLoadingTimer) {
        window.clearTimeout(__pjaxLoadingTimer)
        __pjaxLoadingTimer = null
    }

    if (__pjaxLoading) {
        __pjaxLoadingTimer = window.setTimeout(function() {
            root.classList.add('is-pjax-loading')
        }, 120)
        return
    }

    root.classList.remove('is-pjax-loading')
}

/**
 * 立刻滚回页面顶部并标记程序滚动，避免触发无谓的目录中间态刷新
 */
function scrollToTop() {
    var start = window.scrollY || document.documentElement.scrollTop || 0
    if (start <= 0) return
    window.__isProgrammaticScroll = true
    window.scrollTo(0, 0)
    window.__isProgrammaticScroll = false
}

/**
 * 初始化返回顶部按钮，用状态布尔值避免每次滚动重复操作 classList
 */
function initBackToTop() {
    var button = document.getElementById('back-to-top')
    if (!button) return

    if (button.__backToTopBound && typeof button.__toggleBackToTop === 'function') {
        button.__toggleBackToTop()
        return
    }

    var isShown = false
    button.__toggleBackToTop = function() {
        var shouldShow = (window.scrollY || document.documentElement.scrollTop || 0) > 300
        if (shouldShow === isShown) return
        isShown = shouldShow
        button.classList.toggle('show', isShown)
    }

    registerScrollHandler(button.__toggleBackToTop)
    button.addEventListener('click', scrollToTop)

    button.__backToTopBound = true
    button.__toggleBackToTop()
}

/**
 * 绑定顶部站点 Logo 点击事件：首页直接回顶，其他页通过 PJAX 返回首页
 */
function initLogoScrollTop() {
    var logoLink = document.querySelector('.site-header .branding a')
    if (!logoLink || logoLink.__logoTopBound) return

    logoLink.addEventListener('click', function(event) {
        if (event.defaultPrevented) return
        if (event.button !== 0) return
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return

        event.preventDefault()
        var href = logoLink.getAttribute('href') || '/'
        var target = extractPathname(href)
        if (normalizePathname(window.location.pathname) === normalizePathname(target)) {
            window.scrollTo(0, 0)
            return
        }
        if (typeof window.__navigateWithPjax === 'function') {
            window.__navigateWithPjax(href, { push: true })
            return
        }
        window.location.href = href
    })

    logoLink.__logoTopBound = true
}

/**
 * 动态注入 Giscus 评论区脚本
 * @param {Element} container Giscus 挂载容器
 */
function loadGiscus(container) {
    if (!container) return
    if (container.getAttribute('data-loaded') === '1') return

    var repo = container.getAttribute('data-repo')
    if (!repo) return

    var script = document.createElement('script')
    script.src = 'https://giscus.app/client.js'
    script.async = true

    var attrs = [
        'data-repo',
        'data-repo-id',
        'data-category',
        'data-category-id',
        'data-mapping',
        'data-strict',
        'data-reactions-enabled',
        'data-emit-metadata',
        'data-input-position',
        'data-theme',
        'data-lang',
        'data-loading'
    ]

    for (var i = 0; i < attrs.length; i += 1) {
        var key = attrs[i]
        var value = container.getAttribute(key)
        if (value) {
            script.setAttribute(key, value)
        }
    }

    container.innerHTML = ''
    container.appendChild(script)
    container.setAttribute('data-loaded', '1')
}

/**
 * 清理尚未触发的 Giscus 懒加载观察器，防止 PJAX 切页泄漏
 */
function cleanupGiscusObserver() {
    if (__giscusObserver) {
        __giscusObserver.disconnect()
        __giscusObserver = null
    }
}

/**
 * 一次性向 <head> 注入 Giscus 预连接提示，加速 PJAX 跳转文章页后的 TLS 握手
 */
function ensureGiscusPreconnect() {
    if (document.getElementById('giscus-preconnect')) return
    var link = document.createElement('link')
    link.id = 'giscus-preconnect'
    link.rel = 'preconnect'
    link.href = 'https://giscus.app'
    link.crossOrigin = 'anonymous'
    document.head.appendChild(link)
}

/**
 * 初始化 Giscus 评论区：默认在首帧绘制后立即后台加载，用户读文章期间即可完成渲染，滑到底部零等待
 */
function initGiscus() {
    cleanupGiscusObserver()
    var container = document.getElementById('giscus-container')
    if (!container) return

    ensureGiscusPreconnect()

    var loading = (container.getAttribute('data-loading') || 'eager').toLowerCase()
    if (loading !== 'lazy' || typeof window.IntersectionObserver !== 'function') {
        runAfterFirstPaint(function() {
            var current = document.getElementById('giscus-container')
            if (current === container) {
                loadGiscus(container)
            }
        })
        return
    }

    __giscusObserver = new IntersectionObserver(function(entries) {
        for (var i = 0; i < entries.length; i += 1) {
            if (!entries[i].isIntersecting) continue
            loadGiscus(container)
            cleanupGiscusObserver()
            return
        }
    }, { rootMargin: '800px 0px' })

    __giscusObserver.observe(container)
}

/**
 * 按 ID 幂等动态加载外部脚本，多个调用方共用同一次下载
 * @param {string} id 脚本 DOM ID
 * @param {string} src 脚本地址
 * @returns {Promise<void>} 加载完成 Promise
 */
function ensureScriptOnce(id, src) {
    return new Promise(function(resolve, reject) {
        var existed = document.getElementById(id)
        if (existed) {
            if (existed.getAttribute('data-loaded') === '1') {
                resolve()
                return
            }
            existed.addEventListener('load', function() { resolve() }, { once: true })
            existed.addEventListener('error', reject, { once: true })
            return
        }

        var script = document.createElement('script')
        script.id = id
        script.src = src
        script.defer = true
        script.addEventListener('load', function() {
            script.setAttribute('data-loaded', '1')
            resolve()
        }, { once: true })
        script.addEventListener('error', reject, { once: true })
        document.head.appendChild(script)
    })
}

/**
 * 监听并平稳展示 Live2D 容器，仅观察 document.body 直接子节点以杜绝全树回调开销
 * @param {{ width: number, height: number }} displayOptions 展示宽高
 */
function revealLive2DWidget(displayOptions) {
    var expectedWidth = displayOptions && Number.isFinite(displayOptions.width) ? displayOptions.width : 150
    var expectedHeight = displayOptions && Number.isFinite(displayOptions.height) ? displayOptions.height : 300

    var applyWidgetBounds = function(widget) {
        if (!widget) return
        widget.style.maxWidth = expectedWidth + 'px'
        widget.style.maxHeight = expectedHeight + 'px'
        widget.style.overflow = 'hidden'

        var canvas = widget.querySelector('canvas')
        if (!canvas) return
        canvas.style.width = '100%'
        canvas.style.height = '100%'
        canvas.style.maxWidth = '100%'
        canvas.style.maxHeight = '100%'
    }

    var shouldWaitForStableSize = function(widget) {
        if (!widget) return false
        var rect = widget.getBoundingClientRect()
        if (!rect || !rect.width || !rect.height) return true
        if (rect.width > expectedWidth * 2.5 || rect.height > expectedHeight * 2.5) return true
        if (rect.width > window.innerWidth * 0.95 || rect.height > window.innerHeight * 0.95) return true
        return false
    }

    var markReady = function(widget, retries) {
        if (!widget) return
        if (widget.getAttribute('data-live2d-ready') === '1') return

        applyWidgetBounds(widget)

        var currentRetries = Number.isFinite(retries) ? retries : 0
        if (currentRetries < 12 && shouldWaitForStableSize(widget)) {
            window.setTimeout(function() {
                markReady(widget, currentRetries + 1)
            }, 50)
            return
        }

        window.requestAnimationFrame(function() {
            applyWidgetBounds(widget)
            widget.classList.add('live2d-ready')
            widget.setAttribute('data-live2d-ready', '1')
        })
    }

    var existed = document.getElementById('live2d-widget')
    if (existed) {
        markReady(existed, 0)
        return
    }

    if (!document.body || typeof window.MutationObserver !== 'function') return

    var observer = new MutationObserver(function() {
        var widget = document.getElementById('live2d-widget')
        if (!widget) return
        markReady(widget, 0)
        observer.disconnect()
    })

    // #live2d-widget 直接挂载在 document.body 下，无需 subtree: true
    observer.observe(document.body, { childList: true })
    window.setTimeout(function() {
        observer.disconnect()
        markReady(document.getElementById('live2d-widget'), 0)
    }, 6000)
}

/**
 * 判断当前环境是否需要加载 Live2D（移动端关闭展示或弱网省流量时直接跳过，0 字节下载）
 * @returns {boolean} 是否加载 Live2D
 */
function shouldLoadLive2D() {
    if (!__live2dOptions || !__live2dOptions.enable) return false
    if (!__live2dOptions.script || !__live2dOptions.model) return false
    if (__live2dOptions.mobile === false && window.innerWidth <= 760) return false
    if (!shouldPrefetchPjax()) return false
    return true
}

/**
 * 首帧绘制完成后再触发回调，既不阻塞 FCP 又能尽快启动后续并行任务
 * @param {Function} callback 首屏绘制完成后的回调
 */
function runAfterFirstPaint(callback) {
    if (typeof window.requestAnimationFrame !== 'function') {
        window.setTimeout(callback, 16)
        return
    }
    window.requestAnimationFrame(function() {
        window.requestAnimationFrame(callback)
    })
}

/**
 * 并行预热 Live2D 脚本分块、模型数据与贴图，打平原本 4 级串行瀑布流且不重复下载
 * @param {{ fetch?: string[], images?: string[] }} preload 构建期解析出的模型资源清单
 * @returns {Promise<void>} 所有预热请求完成（或失败兜底）后的 Promise
 */
function warmLive2DAssets(preload) {
    if (!preload) return Promise.resolve()

    var tasks = []
    var fetchUrls = Array.isArray(preload.fetch) ? preload.fetch : []
    var imageUrls = Array.isArray(preload.images) ? preload.images : []

    if (typeof window.fetch === 'function') {
        for (var i = 0; i < fetchUrls.length; i += 1) {
            tasks.push(
                fetch(fetchUrls[i], { credentials: 'same-origin', priority: 'low' })
                    .then(function(res) { return res.arrayBuffer() })
                    .catch(function() {})
            )
        }
    }

    for (var j = 0; j < imageUrls.length; j += 1) {
        tasks.push(new Promise(function(resolve) {
            var img = new Image()
            // Live2D WebGL 纹理以匿名 CORS 方式加载，保持一致才能直接命中缓存
            img.crossOrigin = 'anonymous'
            img.onload = resolve
            img.onerror = resolve
            img.src = imageUrls[j]
        }))
    }

    if (!tasks.length) return Promise.resolve()
    return Promise.all(tasks).then(function() {})
}

/**
 * 在首屏首帧绘制完成后立刻并行拉取并初始化 Live2D：零阻塞 FCP、小猫单轮并行秒出、移动端 0 字节
 */
function initLive2D() {
    if (!shouldLoadLive2D()) return

    var width = parseInt(__live2dOptions.width, 10)
    var height = parseInt(__live2dOptions.height, 10)
    var resolvedWidth = Number.isFinite(width) ? width : 150
    var resolvedHeight = Number.isFinite(height) ? height : 300
    var displayOptions = { width: resolvedWidth, height: resolvedHeight }

    if (document.documentElement && document.documentElement.style) {
        document.documentElement.style.setProperty('--live2d-widget-width', resolvedWidth + 'px')
        document.documentElement.style.setProperty('--live2d-widget-height', resolvedHeight + 'px')
    }

    var onlyOnce = __live2dOptions.once !== false
    var existingWidget = document.getElementById('live2d-widget')
    if (onlyOnce && window.__live2dInitialized && existingWidget) {
        revealLive2DWidget(displayOptions)
        return
    }

    runAfterFirstPaint(function startLive2D() {
        if (!shouldLoadLive2D()) return

        // 主脚本与分块/模型/贴图同时并行拉取，消除 4 级串行瀑布
        var warmPromise = warmLive2DAssets(__live2dOptions.preload)
        var scriptPromise = ensureScriptOnce('live2d-widget-script', __live2dOptions.script)

        // 最多等预热 600ms，防止极慢网络拖慢初始化，正常网络下可直接全部命中缓存
        var boundedWarm = Promise.race([
            warmPromise,
            new Promise(function(resolve) { window.setTimeout(resolve, 600) })
        ])

        Promise.all([scriptPromise, boundedWarm]).then(function() {
            if (!window.L2Dwidget || typeof window.L2Dwidget.init !== 'function') return

            var widget = document.getElementById('live2d-widget')
            if (widget) {
                window.__live2dInitialized = true
                revealLive2DWidget(displayOptions)
                return
            }

            revealLive2DWidget(displayOptions)

            var hOffset = parseInt(__live2dOptions.hOffset, 10)
            var vOffset = parseInt(__live2dOptions.vOffset, 10)
            var scale = typeof __live2dOptions.scale === 'number' ? __live2dOptions.scale : parseFloat(__live2dOptions.scale)

            window.L2Dwidget.init({
                model: { jsonPath: __live2dOptions.model },
                display: {
                    position: __live2dOptions.position || 'right',
                    width: resolvedWidth,
                    height: resolvedHeight,
                    hOffset: Number.isFinite(hOffset) ? hOffset : 0,
                    vOffset: Number.isFinite(vOffset) ? vOffset : -20
                },
                mobile: {
                    show: __live2dOptions.mobile !== false,
                    scale: Number.isFinite(scale) ? scale : 0.8
                },
                react: {
                    opacityDefault: Number.isFinite(__live2dOptions.opacityDefault) ? __live2dOptions.opacityDefault : 0.7,
                    opacityOnHover: Number.isFinite(__live2dOptions.opacityOnHover) ? __live2dOptions.opacityOnHover : 0.2
                }
            })
            window.__live2dInitialized = true

            window.setTimeout(function() { revealLive2DWidget(displayOptions) }, 120)
            window.setTimeout(function() { revealLive2DWidget(displayOptions) }, 420)
        }).catch(function() {})
    })
}

/**
 * 按需加载并初始化 medium-zoom 单例（首次交互时才下载 9.6KB 脚本）
 * @returns {Promise<Object|null>} medium-zoom 实例 Promise
 */
function ensureMediumZoom() {
    if (window.__mediumZoomInstance) {
        return Promise.resolve(window.__mediumZoomInstance)
    }
    if (!__themeAssets.mediumZoom) {
        return Promise.resolve(null)
    }
    if (__mediumZoomPromise) {
        return __mediumZoomPromise
    }

    __mediumZoomPromise = ensureScriptOnce('medium-zoom-script', __themeAssets.mediumZoom).then(function() {
        if (!window.mediumZoom) return null
        if (!window.__mediumZoomInstance) {
            window.__mediumZoomInstance = window.mediumZoom({
                margin: 24,
                background: 'rgba(0, 0, 0, 0.9)',
                scrollOffset: 40
            })
            window.__mediumZoomInstance.on('open', function() {
                document.body.classList.add('zoom-preview-open')
            })
            window.__mediumZoomInstance.on('closed', function() {
                document.body.classList.remove('zoom-preview-open')
            })
        }
        return window.__mediumZoomInstance
    }).catch(function() {
        __mediumZoomPromise = null
        return null
    })

    return __mediumZoomPromise
}

/**
 * 使用全局事件委托实现正文图片点击放大：悬停时按需预热，点击时加载并立即展开
 */
function initImagePreviewDelegate() {
    if (__imagePreviewBound) return

    // 桌面端鼠标首次移入正文图片时提前静默拉取脚本，点击时零等待
    document.addEventListener('pointerenter', function(event) {
        if (event.pointerType && event.pointerType !== 'mouse') return
        var target = event.target
        if (!target || target.tagName !== 'IMG') return
        if (!target.closest || !target.closest('.post-content')) return
        if (window.__mediumZoomInstance || __mediumZoomPromise) return
        ensureMediumZoom()
    }, true)

    document.addEventListener('click', function(event) {
        var target = event.target
        if (!target || target.tagName !== 'IMG') return
        if (!target.closest || !target.closest('.post-content')) return
        if (target.closest('a')) return
        if (target.classList.contains('medium-zoom-image')) return

        event.preventDefault()
        target.classList.add('previewable-image')

        ensureMediumZoom().then(function(zoom) {
            if (!zoom) return
            zoom.attach(target)
            zoom.open({ target: target })
        })
    })

    __imagePreviewBound = true
}

/**
 * 为尚未被静态化处理过的正文标题补全 ID 与锚点链接（兼容纯动态或无构建期注入场景）
 */
function initHeadingAnchors() {
    var content = document.querySelector('.post-content')
    if (!content) return
    if (content.querySelector('.header-anchor')) return

    var headings = content.querySelectorAll('h2, h3, h4, h5, h6')
    if (!headings.length) return

    var usedIds = {}
    var slugify = function(text) {
        return text
            .trim()
            .toLowerCase()
            .replace(/\s+/g, '-')
            .replace(/[^\w\-\u4e00-\u9fff]/g, '')
    }

    for (var i = 0; i < headings.length; i += 1) {
        var heading = headings[i]
        var text = (heading.textContent || '').trim()
        if (!text) continue

        var id = heading.id
        if (!id) {
            var base = slugify(text) || 'section'
            var candidate = base
            var count = 1
            while (document.getElementById(candidate) || usedIds[candidate]) {
                count += 1
                candidate = base + '-' + count
            }
            heading.id = candidate
            id = candidate
        }
        usedIds[id] = true

        var anchor = document.createElement('a')
        anchor.className = 'header-anchor'
        anchor.href = '#' + id
        anchor.setAttribute('aria-label', '跳转到 ' + text)
        anchor.textContent = '#'
        heading.insertBefore(anchor, heading.firstChild)
    }
}

/**
 * 二分查找当前滚动阈值对应的最后一个已越过标题下标
 * @param {number[]} tops 递增的标题顶部坐标数组
 * @param {number} threshold 当前滚动阈值
 * @returns {number} 命中的标题索引
 */
function findActiveHeadingIndex(tops, threshold) {
    var low = 0
    var high = tops.length - 1
    var result = 0

    while (low <= high) {
        var mid = (low + high) >> 1
        if (tops[mid] <= threshold) {
            result = mid
            low = mid + 1
        } else {
            high = mid - 1
        }
    }

    return result
}

/**
 * 初始化文章目录（TOC）：优先复用构建期 SSR DOM，采用二分 scroll-spy、边界剪枝指针追踪与 rAF 节流
 */
function initPostToc() {
    if (typeof __postTocCleanup === 'function') {
        __postTocCleanup()
        __postTocCleanup = null
    }

    var tocRegion = document.querySelector('.post-toc-region')
    if (!tocRegion) return

    var tocSystem = tocRegion.querySelector('.post-toc-system')
    var railList = tocRegion.querySelector('.post-toc-rail-list')
    var panel = tocRegion.querySelector('.post-toc-panel')
    var listWrap = tocRegion.querySelector('.post-toc-list-wrap')
    var indicator = tocRegion.querySelector('.post-toc-indicator')
    var list = tocRegion.querySelector('.post-toc-list')
    var content = document.querySelector('.post-main .post-content') || document.querySelector('.post-content')
    if (!tocSystem || !railList || !panel || !listWrap || !list || !content) return

    var items = []
    var existingPanelItems = list.querySelectorAll('.post-toc-item')
    var existingRailItems = railList.querySelectorAll('.post-toc-rail-item')

    // 优先直接绑定构建期生成的静态目录 DOM，彻底省去客户端节点创建与重排
    if (existingPanelItems.length && existingPanelItems.length === existingRailItems.length) {
        for (var k = 0; k < existingPanelItems.length; k += 1) {
            var pLi = existingPanelItems[k]
            var rLi = existingRailItems[k]
            var pLink = pLi.querySelector('.post-toc-link')
            var rLink = rLi.querySelector('.post-toc-rail-link')
            var targetId = pLink ? pLink.getAttribute('data-toc-target') : ''
            var targetHeading = targetId ? document.getElementById(targetId) : null
            if (!pLink || !rLink || !targetHeading) continue

            items.push({
                id: targetId,
                panelLi: pLi,
                panelLink: pLink,
                railLi: rLi,
                railLink: rLink,
                heading: targetHeading
            })
        }
    } else {
        // 兼容无 SSR 目录的页面：使用 DocumentFragment 一次性批量挂载
        var headings = content.querySelectorAll('h2, h3, h4')
        if (!headings.length) {
            tocRegion.style.display = 'none'
            return
        }

        railList.innerHTML = ''
        list.innerHTML = ''

        var panelFrag = document.createDocumentFragment()
        var railFrag = document.createDocumentFragment()
        var usedIds = {}
        var slugify = function(text) {
            return text
                .trim()
                .toLowerCase()
                .replace(/\s+/g, '-')
                .replace(/[^\w\-\u4e00-\u9fff]/g, '')
        }

        for (var j = 0; j < headings.length; j += 1) {
            var heading = headings[j]
            var text = (heading.textContent || '').replace(/^#\s*/, '').trim()
            if (!text) continue

            var id = heading.id
            if (!id) {
                var base = slugify(text) || 'section'
                var candidate = base
                var count = 1
                while (document.getElementById(candidate) || usedIds[candidate]) {
                    count += 1
                    candidate = base + '-' + count
                }
                heading.id = candidate
                id = candidate
            }
            usedIds[id] = true

            var level = parseInt(heading.tagName.replace('H', ''), 10) || 2
            var panelLi = document.createElement('li')
            panelLi.className = 'post-toc-item level-' + level
            var panelLink = document.createElement('a')
            panelLink.className = 'post-toc-link'
            panelLink.href = '#' + id
            panelLink.textContent = text
            panelLink.setAttribute('data-toc-target', id)
            panelLi.appendChild(panelLink)
            panelFrag.appendChild(panelLi)

            var railLi = document.createElement('li')
            railLi.className = 'post-toc-rail-item level-' + level
            var railLink = document.createElement('a')
            railLink.className = 'post-toc-rail-link'
            railLink.href = '#' + id
            railLink.setAttribute('data-toc-target', id)
            railLink.setAttribute('aria-label', text)
            railLink.setAttribute('title', text)
            railLi.appendChild(railLink)
            railFrag.appendChild(railLi)

            items.push({
                id: id,
                panelLi: panelLi,
                panelLink: panelLink,
                railLi: railLi,
                railLink: railLink,
                heading: heading
            })
        }

        list.appendChild(panelFrag)
        railList.appendChild(railFrag)
    }

    if (!items.length) {
        tocRegion.style.display = 'none'
        return
    }

    var prefersReducedMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)').matches : false
    var railMediaQuery = window.matchMedia ? window.matchMedia('(max-width: 1200px)') : null
    var isRailMode = function() {
        return railMediaQuery ? !railMediaQuery.matches : false
    }

    var smoothScrollTo = function(targetY, duration) {
        var start = window.scrollY || document.documentElement.scrollTop || 0
        var distance = targetY - start
        if (Math.abs(distance) < 1) return

        var startTime = null
        var step = function(timestamp) {
            if (!startTime) startTime = timestamp
            var progress = Math.min((timestamp - startTime) / duration, 1)
            var eased = 1 - Math.pow(1 - progress, 3)
            window.scrollTo(0, Math.round(start + distance * eased))
            if (progress < 1) {
                window.requestAnimationFrame(step)
            }
        }

        window.requestAnimationFrame(step)
    }

    var alignToHash = function() {
        if (!window.location || !window.location.hash) return
        scrollToHash(window.location.hash)
    }

    var headingTops = []
    var lastActiveIndex = -1
    var refreshHeadingTops = function() {
        headingTops = new Array(items.length)
        var scrollTop = window.scrollY || document.documentElement.scrollTop || 0
        for (var i = 0; i < items.length; i += 1) {
            headingTops[i] = items[i].heading.getBoundingClientRect().top + scrollTop
        }
    }

    var updateIndicator = function(activeItem) {
        if (!indicator || !activeItem) return
        var offset = activeItem.panelLi.offsetTop - list.scrollTop
        indicator.style.transform = 'translateY(' + offset + 'px)'
        indicator.style.height = Math.max(activeItem.panelLi.offsetHeight - 4, 10) + 'px'
    }

    var ensureVisible = function(activeItem) {
        var top = activeItem.panelLi.offsetTop
        var bottom = top + activeItem.panelLi.offsetHeight
        if (top < list.scrollTop + 6) {
            list.scrollTop = Math.max(top - 6, 0)
            return
        }
        if (bottom > list.scrollTop + list.clientHeight - 6) {
            list.scrollTop = bottom - list.clientHeight + 6
        }
    }

    var updateActive = function(force) {
        if (window.__isProgrammaticScroll) return
        if (!headingTops.length) {
            refreshHeadingTops()
        }
        var scrollTop = window.scrollY || document.documentElement.scrollTop || 0
        var activeIndex = findActiveHeadingIndex(headingTops, scrollTop + 140)

        // 活跃标题未变化时直接短路，避免滚动帧中任何 DOM 读写
        if (!force && activeIndex === lastActiveIndex) return

        if (lastActiveIndex >= 0 && items[lastActiveIndex]) {
            items[lastActiveIndex].panelLi.classList.remove('is-active')
            items[lastActiveIndex].railLi.classList.remove('is-active')
        } else {
            for (var i = 0; i < items.length; i += 1) {
                items[i].panelLi.classList.remove('is-active')
                items[i].railLi.classList.remove('is-active')
            }
        }

        lastActiveIndex = activeIndex
        var active = items[activeIndex] || items[0]
        active.panelLi.classList.add('is-active')
        active.railLi.classList.add('is-active')

        // 桌面宽屏下 .post-toc-panel 为 display:none，跳过对隐藏面板的布局读取
        if (!isRailMode()) {
            ensureVisible(active)
            updateIndicator(active)
        }
    }

    var HINT_OPEN_DELAY = 120
    var HINT_CLOSE_DELAY = 80
    var ENGAGE_PADDING = 40
    var railGeometry = null
    var pointerFrame = null
    var resizeFrame = null
    var lastPointerEvent = null
    var hoverIndex = -1
    var isEngaged = false
    var hintLocked = false
    var hintOpenTimer = null
    var hintCloseTimer = null
    var lastEngageValue = -1
    var hint = tocRegion.querySelector('.post-toc-hint')

    // 目录条固定在右侧，只在初始化与窗口变化时批量测量一次
    var refreshRailGeometry = function() {
        railGeometry = null
        if (!isRailMode() || !hint || !items.length) return

        var bounds = railList.getBoundingClientRect()
        if (!bounds.height) return
        var centers = new Array(items.length)
        for (var i = 0; i < items.length; i += 1) {
            var rect = items[i].railLi.getBoundingClientRect()
            centers[i] = rect.top + rect.height / 2 - bounds.top
        }
        railGeometry = {
            left: bounds.left,
            right: bounds.right,
            top: bounds.top,
            bottom: bounds.bottom,
            centers: centers
        }
    }

    var clearHintTimers = function() {
        if (hintOpenTimer) {
            window.clearTimeout(hintOpenTimer)
            hintOpenTimer = null
        }
        if (hintCloseTimer) {
            window.clearTimeout(hintCloseTimer)
            hintCloseTimer = null
        }
    }

    var syncHint = function() {
        if (hoverIndex < 0 || !railGeometry) return
        hint.textContent = items[hoverIndex].panelLink.textContent
        hint.style.setProperty('--hint-y', railGeometry.centers[hoverIndex] + 'px')
    }

    var openHint = function() {
        if (hoverIndex < 0) return
        syncHint()
        tocSystem.classList.remove('is-hint-locked')
        tocSystem.classList.add('is-hint-open')
    }

    var closeHint = function() {
        if (tocSystem.matches && tocSystem.matches(':focus-within')) return
        tocSystem.classList.remove('is-hint-open')
        tocSystem.classList.remove('is-hint-locked')
    }

    var scheduleHintOpen = function() {
        if (hintLocked || hoverIndex < 0 || hintOpenTimer || tocSystem.classList.contains('is-hint-open')) return
        hintOpenTimer = window.setTimeout(function() {
            hintOpenTimer = null
            openHint()
        }, HINT_OPEN_DELAY)
    }

    var scheduleHintClose = function() {
        hintLocked = false
        if (tocSystem.classList.contains('is-hint-open')) {
            if (!hintCloseTimer) {
                hintCloseTimer = window.setTimeout(function() {
                    hintCloseTimer = null
                    closeHint()
                }, HINT_CLOSE_DELAY)
            }
            return
        }
        tocSystem.classList.remove('is-hint-locked')
    }

    // 仅更新旧热区与新热区周围最多 5 个刻度，避免大文章全量切换 class
    var setHoverIndex = function(index) {
        if (index === hoverIndex) return
        var prevIndex = hoverIndex
        hoverIndex = index

        if (prevIndex >= 0) {
            var pStart = Math.max(0, prevIndex - 2)
            var pEnd = Math.min(items.length - 1, prevIndex + 2)
            for (var p = pStart; p <= pEnd; p += 1) {
                items[p].railLi.classList.remove('is-peak', 'is-near', 'is-mid')
            }
        }

        if (index >= 0) {
            var start = Math.max(0, index - 2)
            var end = Math.min(items.length - 1, index + 2)
            for (var i = start; i <= end; i += 1) {
                var distance = Math.abs(i - index)
                if (distance === 0) items[i].railLi.classList.add('is-peak')
                else if (distance === 1) items[i].railLi.classList.add('is-near')
                else if (distance === 2) items[i].railLi.classList.add('is-mid')
            }
        }

        if (tocSystem.classList.contains('is-hint-open')) syncHint()
    }

    var locatePointer = function(event) {
        var x = event.clientX
        var y = event.clientY
        if (x < railGeometry.left - ENGAGE_PADDING || x > railGeometry.right ||
            y < railGeometry.top || y > railGeometry.bottom) {
            return null
        }

        var localY = y - railGeometry.top
        var nearest = 0
        var nearestDistance = Infinity
        for (var i = 0; i < railGeometry.centers.length; i += 1) {
            var distance = Math.abs(railGeometry.centers[i] - localY)
            if (distance < nearestDistance) {
                nearestDistance = distance
                nearest = i
            }
        }

        var engage = 1 - Math.max(0, Math.min(1, (railGeometry.left - x) / ENGAGE_PADDING))
        return { index: nearest, engage: engage }
    }

    var updatePointerState = function() {
        pointerFrame = null
        var event = lastPointerEvent
        lastPointerEvent = null
        if (!event) return

        var zone = (document.visibilityState === 'hidden' || !railGeometry) ? null : locatePointer(event)
        if (!zone) {
            if (hintOpenTimer) {
                window.clearTimeout(hintOpenTimer)
                hintOpenTimer = null
            }
            isEngaged = false
            tocSystem.classList.remove('is-engaged')
            setHoverIndex(-1)
            scheduleHintClose()
            return
        }

        isEngaged = true
        tocSystem.classList.add('is-engaged')
        var engage = Math.round(zone.engage * 20) / 20
        if (engage !== lastEngageValue) {
            lastEngageValue = engage
            tocSystem.style.setProperty('--rail-engage', String(engage))
        }
        setHoverIndex(zone.index)
        scheduleHintOpen()
    }

    var onPointerMove = function(event) {
        if (!railGeometry) return
        if (event.pointerType && event.pointerType !== 'mouse' && event.pointerType !== 'pen') return

        // 指针远离监控热区且未处于激活态时直接剪枝，不调度任何 rAF
        if (!isEngaged && (
            event.clientX < railGeometry.left - ENGAGE_PADDING ||
            event.clientX > railGeometry.right ||
            event.clientY < railGeometry.top ||
            event.clientY > railGeometry.bottom
        )) {
            return
        }

        lastPointerEvent = event
        if (!pointerFrame) {
            pointerFrame = window.requestAnimationFrame(updatePointerState)
        }
    }

    var onPointerLeave = function() {
        if (pointerFrame) {
            window.cancelAnimationFrame(pointerFrame)
            pointerFrame = null
        }
        lastPointerEvent = null
        clearHintTimers()
        isEngaged = false
        tocSystem.classList.remove('is-engaged')
        setHoverIndex(-1)
        scheduleHintClose()
    }

    var onFocusIn = function(event) {
        if (!isRailMode() || !hint) return
        clearHintTimers()
        hintLocked = false
        for (var i = 0; i < items.length; i += 1) {
            if (items[i].railLink === event.target) {
                setHoverIndex(i)
                isEngaged = true
                tocSystem.classList.add('is-engaged')
                openHint()
                return
            }
        }
    }

    var onFocusOut = function() {
        window.setTimeout(closeHint, 0)
    }

    var navigateToItem = function(item, event) {
        if (event.defaultPrevented) return
        if (event.button !== 0) return
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return

        event.preventDefault()

        var headerOffset = getHeaderHeight(false)
        var target = item.heading.getBoundingClientRect().top + (window.scrollY || document.documentElement.scrollTop || 0) - headerOffset
        if (target < 0) target = 0

        if (prefersReducedMotion) {
            window.scrollTo(0, target)
        } else {
            smoothScrollTo(target, 450)
        }

        if ((typeof event.detail === 'number' ? event.detail > 0 : true) && event.currentTarget && typeof event.currentTarget.blur === 'function') {
            event.currentTarget.blur()
        }

        if (item.id) {
            window.history.pushState(null, '', '#' + item.id)
        }

        if (isRailMode()) {
            clearHintTimers()
            hintLocked = true
            tocSystem.classList.remove('is-hint-open')
            tocSystem.classList.add('is-hint-locked')
        }
    }

    // 通过单个事件委托处理全部目录项点击，不再为每个标题单独绑定 2 个监听器
    var itemById = {}
    for (var m = 0; m < items.length; m += 1) {
        itemById[items[m].id] = items[m]
    }
    var onTocClick = function(event) {
        var link = event.target && event.target.closest ? event.target.closest('a[data-toc-target]') : null
        if (!link) return
        var item = itemById[link.getAttribute('data-toc-target')]
        if (!item) return
        navigateToItem(item, event)
    }

    var onResize = function() {
        if (resizeFrame) return
        resizeFrame = window.requestAnimationFrame(function() {
            resizeFrame = null
            getHeaderHeight(true)
            refreshHeadingTops()
            refreshRailGeometry()
            updateActive(true)
        })
    }

    var onLoad = function() {
        getHeaderHeight(true)
        refreshHeadingTops()
        refreshRailGeometry()
        updateActive(true)
        alignToHash()
    }

    var unregisterScroll = registerScrollHandler(function() {
        updateActive(false)
    })
    window.addEventListener('resize', onResize, { passive: true })
    window.addEventListener('load', onLoad)
    window.addEventListener('hashchange', alignToHash)
    document.addEventListener('pointermove', onPointerMove, { passive: true })
    document.documentElement.addEventListener('mouseleave', onPointerLeave)
    window.addEventListener('blur', onPointerLeave)
    tocSystem.addEventListener('focusin', onFocusIn)
    tocSystem.addEventListener('focusout', onFocusOut)
    tocSystem.addEventListener('click', onTocClick)

    // 仅对未自带固有尺寸的外部图片监听 load 以修正标题坐标
    var contentImages = content.querySelectorAll('img')
    for (var n = 0; n < contentImages.length; n += 1) {
        var image = contentImages[n]
        if (image.complete || (image.hasAttribute('width') && image.hasAttribute('height'))) continue
        image.addEventListener('load', onResize, { once: true })
        image.addEventListener('error', onResize, { once: true })
    }

    __postTocCleanup = function() {
        unregisterScroll()
        window.removeEventListener('resize', onResize)
        window.removeEventListener('load', onLoad)
        window.removeEventListener('hashchange', alignToHash)
        if (pointerFrame) {
            window.cancelAnimationFrame(pointerFrame)
            pointerFrame = null
        }
        if (resizeFrame) {
            window.cancelAnimationFrame(resizeFrame)
            resizeFrame = null
        }
        clearHintTimers()
        document.removeEventListener('pointermove', onPointerMove)
        document.documentElement.removeEventListener('mouseleave', onPointerLeave)
        window.removeEventListener('blur', onPointerLeave)
        tocSystem.removeEventListener('focusin', onFocusIn)
        tocSystem.removeEventListener('focusout', onFocusOut)
        tocSystem.removeEventListener('click', onTocClick)
    }

    refreshHeadingTops()
    refreshRailGeometry()
    updateActive(true)
    if (window.location && window.location.hash) {
        window.setTimeout(alignToHash, 0)
    }
}

/**
 * 初始化当前页面级功能（首屏进入与每次 PJAX 切换后调用）
 */
function initPageFeatures() {
    updateNavActiveState()
    initGiscus()
    initHeadingAnchors()
    initPostToc()
    initVercountVisibility()
    initVercount()

    if (!shouldPrefetchPjax()) return
    runAfterWindowLoad(function() {
        scheduleIdle(function() {
            warmPjaxLinkCache(__pjaxWarmLimit)
        }, 2000, 500)
    })
}

/**
 * 在空闲期低优先级预热顶栏尚未缓存的关键导航页面，修复缓存命中时误计数的缺陷
 * @param {number} limit 本次最多发起的新预取数量
 */
function warmPjaxLinkCache(limit) {
    if (!shouldPrefetchPjax()) return
    var links = document.querySelectorAll('.site-header .nav-list-link')
    if (!links || !links.length) return
    var max = Number.isFinite(limit) ? limit : __pjaxWarmLimit
    if (max <= 0) return

    var currentRoute = getRouteKeyFromUrl(new URL(window.location.href))
    var count = 0
    for (var i = 0; i < links.length && count < max; i += 1) {
        var link = links[i]
        if (!isPjaxEligibleLink(link)) continue
        var nextUrl = createPjaxUrl(link.getAttribute('href'))
        if (!nextUrl || getRouteKeyFromUrl(nextUrl) === currentRoute) continue
        if (prefetchPjaxUrl(nextUrl)) {
            count += 1
        }
    }
}

/**
 * 绑定 PJAX 意图预取：pointerdown 零延迟拉取（加速移动端）、pointerenter 40ms 防抖、focusin 即时预取
 */
function initPjaxPrefetch() {
    if (__pjaxPrefetchBound) return

    // 按下即拉取：覆盖移动端触屏与桌面点击，利用按下到抬手的 60-150ms 提前下载
    document.addEventListener('pointerdown', function(event) {
        if (!shouldPrefetchPjax()) return
        if (event.button && event.button !== 0) return
        var link = event.target && event.target.closest ? event.target.closest('a') : null
        if (!isPjaxEligibleLink(link)) return
        prefetchPjaxUrl(link.getAttribute('href'))
    }, { passive: true })

    // 桌面鼠标悬停防抖 40ms 后预取，避免快速划过列表触发大量无效请求
    document.addEventListener('pointerenter', function(event) {
        if (!shouldPrefetchPjax()) return
        var pointerType = (event && event.pointerType ? event.pointerType : '').toLowerCase()
        if (pointerType && pointerType !== 'mouse') return
        var link = event.target && event.target.closest ? event.target.closest('a') : null
        if (!isPjaxEligibleLink(link)) return
        if (link.classList.contains('post-title-link')) {
            ensureGiscusPreconnect()
        }
        var href = link.getAttribute('href')
        if (__pjaxHoverTimer) {
            window.clearTimeout(__pjaxHoverTimer)
        }
        __pjaxHoverTimer = window.setTimeout(function() {
            __pjaxHoverTimer = null
            prefetchPjaxUrl(href)
        }, 40)
    }, true)

    document.addEventListener('pointerleave', function(event) {
        if (!__pjaxHoverTimer) return
        var target = event.target
        if (target && target.tagName === 'A') {
            window.clearTimeout(__pjaxHoverTimer)
            __pjaxHoverTimer = null
        }
    }, true)

    document.addEventListener('focusin', function(event) {
        if (!shouldPrefetchPjax()) return
        var link = event.target && event.target.closest ? event.target.closest('a') : null
        if (!isPjaxEligibleLink(link)) return
        prefetchPjaxUrl(link.getAttribute('href'))
    }, true)

    __pjaxPrefetchBound = true
}

/**
 * 替换当前页面的 main 与 footer 容器，优先使用节点克隆替代二次 innerHTML 解析
 * @param {{ mainNode: Element, footerNode: Element, nextDoc?: Document, snapshot?: Object }} payload 切换载荷
 * @returns {boolean} 是否替换成功
 */
function swapPjaxContainers(payload) {
    var currentRoot = document.getElementById('swup')
    if (!currentRoot || !payload || !payload.mainNode || !payload.footerNode) return false

    closeAllWxQrcodePopovers(null)
    cleanupGiscusObserver()

    if (typeof __postTocCleanup === 'function') {
        __postTocCleanup()
        __postTocCleanup = null
    }

    var currentMain = currentRoot.querySelector('main.container')
    var currentFooter = currentRoot.querySelector('footer')
    if (!currentMain || !currentFooter) return false

    var importedMain = document.importNode(payload.mainNode, true)
    var importedFooter = document.importNode(payload.footerNode, true)

    currentMain.parentNode.replaceChild(importedMain, currentMain)
    currentFooter.parentNode.replaceChild(importedFooter, currentFooter)

    if (payload.nextDoc) {
        syncDocumentHead(payload.nextDoc)
    } else if (payload.snapshot) {
        syncSnapshotHead(payload.snapshot)
    }

    return true
}

/**
 * 将缓存文档或快照应用到当前视图并完成历史记录与功能重绑定
 * @param {URL} nextUrl 目标 URL
 * @param {Object} entry PJAX 缓存条目
 * @param {number} navigationId 本次导航序号
 * @param {{ push?: boolean }} options 导航选项
 * @returns {boolean} 是否成功切换
 */
function applyPjaxNavigation(nextUrl, entry, navigationId, options) {
    if (navigationId !== __pjaxNavigationId) return false

    var applied = false
    if (entry.snapshot) {
        applied = swapPjaxContainers({
            mainNode: entry.snapshot.mainNode,
            footerNode: entry.snapshot.footerNode,
            snapshot: entry.snapshot
        })
    } else {
        if (!entry.doc) entry.doc = parsePjaxDocument(entry.html)
        var nextRoot = entry.doc ? entry.doc.getElementById('swup') : null
        var nextMain = nextRoot ? nextRoot.querySelector('main.container') : null
        var nextFooter = nextRoot ? nextRoot.querySelector('footer') : null
        if (nextMain && nextFooter) {
            applied = swapPjaxContainers({
                mainNode: nextMain,
                footerNode: nextFooter,
                nextDoc: entry.doc
            })
        }
    }

    if (!applied) {
        throw new Error('PJAX target not found')
    }

    if (options.push !== false) {
        window.history.pushState({}, '', nextUrl.href)
    }
    __pjaxCurrentPath = getRouteKeyFromUrl(nextUrl)

    initPageFeatures()

    var nextHash = nextUrl.hash || ''
    if (!scrollToHash(nextHash)) {
        window.scrollTo(0, 0)
    }

    return true
}

/**
 * 执行一次 PJAX 导航：命中缓存直接零网络切换，否则走同 URL 复用请求并带超时回退
 * @param {string} url 目标地址
 * @param {{ push?: boolean }} [options] 导航选项
 * @returns {Promise<boolean>} 导航是否成功
 */
function navigateWithPjax(url, options) {
    options = options || {}

    var nextUrl = createPjaxUrl(url)
    if (!nextUrl) {
        window.location.href = url
        return Promise.resolve(false)
    }

    var navigationId = ++__pjaxNavigationId
    var cached = getCachedPjaxEntry(nextUrl)
    if (cached) {
        try {
            applyPjaxNavigation(nextUrl, cached, navigationId, options)
            return Promise.resolve(true)
        } catch (error) {
            window.location.href = nextUrl.href
            return Promise.resolve(false)
        }
    }

    setPjaxLoading(true)
    var fallbackTimer = window.setTimeout(function() {
        __pjaxNavigationId += 1
        window.location.href = nextUrl.href
    }, __pjaxNavigationTimeoutMs)

    return requestPjaxHtml(nextUrl).then(function() {
        var entry = __pjaxCache.get(getPjaxCacheKey(nextUrl))
        return applyPjaxNavigation(nextUrl, entry, navigationId, options)
    }).catch(function() {
        if (navigationId !== __pjaxNavigationId) return false
        window.location.href = nextUrl.href
        return false
    }).finally(function() {
        window.clearTimeout(fallbackTimer)
        if (navigationId === __pjaxNavigationId) {
            setPjaxLoading(false)
        }
    })
}

/**
 * 初始化全局 PJAX 导航、当前页快照缓存与前进/后退处理
 */
function initPjaxNavigation() {
    if (__pjaxBound) return
    if (!document.getElementById('swup')) return
    if (typeof window.fetch !== 'function') return
    if (!window.history || typeof window.history.pushState !== 'function') return

    __pjaxCurrentPath = getRouteKeyFromUrl(new URL(window.location.href))
    cacheCurrentPageSnapshot()
    initPjaxPrefetch()

    document.addEventListener('click', function(event) {
        var link = event.target && event.target.closest ? event.target.closest('a') : null
        if (!shouldHandlePjaxLink(link, event)) return

        event.preventDefault()
        navigateWithPjax(link.getAttribute('href'), { push: true })
    })

    window.addEventListener('popstate', function() {
        var currentRouteKey = getRouteKeyFromUrl(new URL(window.location.href))
        if (__pjaxCurrentPath && currentRouteKey === __pjaxCurrentPath) {
            if (!scrollToHash(window.location.hash || '')) {
                window.scrollTo(0, 0)
            }
            return
        }
        navigateWithPjax(window.location.href, { push: false })
    })

    window.__navigateWithPjax = function(href, options) {
        return navigateWithPjax(href, options || { push: true })
    }

    __pjaxBound = true
}

/**
 * 全站入口初始化：只执行一次的全局委托与当前页交互初始化
 */
function initPage() {
    initBackToTop()
    initLogoScrollTop()
    initWxQrcodePopover()
    initImagePreviewDelegate()
    initPjaxNavigation()
    initPageFeatures()
    initLive2D()
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initPage)
} else {
    initPage()
}
