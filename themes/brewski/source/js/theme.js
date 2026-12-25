var __scrollHandlers = []
var __scrollListenerBound = false
var __scrollTicking = false
var __cachedHeaderHeight = -1
var __themeAssets = window.__themeAssets || {}
var __live2dOptions = __themeAssets.live2d || {}
var __live2dLoading = false
var __postTocCleanup = null
// 文章侧栏目录与小猫仅在桌面宽度启用。
var __compactViewport = window.matchMedia('(max-width: 1200px)')
var __pjaxBound = false
var __pjaxNavigationTimer = null
var __pjaxNavigationId = 0
var __pjaxCurrentPath = null
var __pjaxCache = new Map()
// 直达和站内切换共用这份元数据清单，切到非文章页时清掉文章时间。
var __pjaxMetaSelectors = [
    'meta[name="description"]',
    'meta[property="og:title"]',
    'meta[property="og:description"]',
    'meta[property="og:url"]',
    'meta[property="article:published_time"]',
    'meta[property="article:modified_time"]'
]
var __pjaxCacheLimit = 24
var __pjaxCacheTtlMs = 30 * 60 * 1000
// 所有页面共用两个后台请求名额，切页只替换尚未启动的任务。
var __pjaxWarmQueue = []
var __pjaxWarmActive = 0
var __pjaxWarmCancel = null
var __pjaxNavigationTimeoutMs = 12000
var __pjaxSlowTimeoutMs = 25000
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
var __imageRecoveryBound = false
var __imageRetryMax = 2
var __imageRetryDelays = [1500, 3500]
var __imageZoomState = null
var __imageZoomToken = 0
var __scrollTopCancel = null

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
 * 根据浏览器网络状态与设备条件划分四档：offline / poor（极弱网或省流量）/ slow（真正慢 3G）/ fast（正常网）
 * 避免将普通高延迟代理宽带误判为弱网而停用桌面功能。
 * @returns {'offline'|'poor'|'slow'|'fast'} 当前网络档位
 */
function getNetworkTier() {
    if (typeof navigator === 'undefined') return 'fast'
    if (navigator.onLine === false) return 'offline'

    var connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection
    if (connection) {
        if (connection.saveData) return 'poor'
        var effectiveType = (connection.effectiveType || '').toLowerCase()
        if (effectiveType === 'slow-2g' || effectiveType === '2g') return 'poor'
        if (effectiveType === '3g') {
            if ((typeof connection.downlink === 'number' && connection.downlink > 0 && connection.downlink < 1.0) ||
                (typeof connection.rtt === 'number' && connection.rtt >= 1000)) {
                return 'slow'
            }
        }
    }

    if (typeof navigator.deviceMemory === 'number' && navigator.deviceMemory > 0 && navigator.deviceMemory < 2) {
        return 'poor'
    }

    return 'fast'
}

/**
 * 判断当前网络和页面可见性是否允许执行预取请求
 * @returns {boolean} 是否适合预取
 */
function shouldPrefetchPjax() {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return false
    var tier = getNetworkTier()
    return tier === 'fast' || tier === 'slow'
}

/**
 * 延迟到主线程空闲后注入 Vercount 阅读量脚本，极弱网或省流量下跳过以礼让正文带宽
 */
function initVercount() {
    if (typeof __vercountIdleCancel === 'function') {
        __vercountIdleCancel()
        __vercountIdleCancel = null
    }

    var tier = getNetworkTier()
    if (tier === 'poor' || tier === 'offline') return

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
 * 只保留切换时需要的节点和页面信息。首个页面还在显示，必须克隆；
 * 预取页来自惰性模板，可以直接取下节点，释放其余页面结构。
 */
function createPjaxSnapshot(source, tagFooter) {
    var root = tagFooter ? source : source.querySelector('#swup')
    var main = root && root.querySelector('main.container')
    var footer = tagFooter || (root && root.querySelector(':scope > footer'))
    if (!main || !footer) throw new Error('找不到站内导航的页面容器')

    var title = source.querySelector('title')
    var styles = source.querySelector('#page-inline-css')
    var metas = {}
    for (var i = 0; i < __pjaxMetaSelectors.length; i += 1) {
        var selector = __pjaxMetaSelectors[i]
        var meta = source.querySelector(selector)
        if (meta) metas[selector] = meta.content
    }

    if (source === document) {
        main = main.cloneNode(true)
        footer = footer.cloneNode(true)
        // 全站只有一个版权区，切页时直接移动该节点。
        footer.querySelector(':scope > .copyright').remove()
    } else {
        // 切页只插入内容，脚本由全局入口统一管理。
        root.querySelectorAll('script, style, link').forEach(function removeAsset(node) {
            node.remove()
        })
        main.remove()
        footer.remove()
    }
    return {
        title: title ? title.textContent : '',
        pageCss: styles ? styles.textContent : '',
        metas: metas,
        mainNode: main,
        footerNode: footer
    }
}

/** 保存页面快照，优先淘汰最久未访问的页面。 */
function setPjaxCache(key, snapshot) {
    __pjaxCache.delete(key)
    __pjaxCache.set(key, { snapshot: snapshot, at: Date.now() })
    if (__pjaxCache.size > __pjaxCacheLimit) {
        __pjaxCache.delete(__pjaxCache.keys().next().value)
    }
}

/** 预取和点击都检查过期时间，避免缓存过期后无法重新预取。 */
function getCachedPjaxEntry(key) {
    var entry = __pjaxCache.get(key)
    if (!entry) return null
    __pjaxCache.delete(key)
    if (Date.now() - entry.at > __pjaxCacheTtlMs) return null
    // 小标签首次使用时才展开模板。仅复用版权区，避免带入文章的上下篇导航。
    if (entry.snapshot.content) {
        var footer = document.createElement('footer')
        entry.snapshot = createPjaxSnapshot(entry.snapshot.content, footer)
    }
    __pjaxCache.set(key, entry)
    return entry.snapshot
}

/** 同一地址只请求、解析一次。模板内容不挂进页面，预取时不执行脚本。 */
function requestPjaxHtml(url, priority) {
    var key = getPjaxCacheKey(url)
    if (__pjaxInFlight[key]) return __pjaxInFlight[key]

    // 目录地址和 /index.html 共用静态切页数据，不重复下载公共样式与站点外壳。
    var path = normalizePathname(url.pathname)
    var dataUrl = '/pjax' + (path === '/' ? '' : path) + '/index.json'
    var request = fetch(dataUrl, { credentials: 'same-origin', priority: priority })
        .then(function readPage(response) {
            if (!response.ok) throw new Error('站内页面请求失败 ' + response.status)
            return response.json()
        })
        .then(function preparePage(data) {
            var template = document.createElement('template')
            template.innerHTML = data.html
            var snapshot = createPjaxSnapshot(template.content)
            setPjaxCache(key, snapshot)
            return snapshot
        })
        .finally(function releaseRequest() {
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

/** 后台预取只占用空闲带宽，用户主动指向的顶栏链接优先。 */
function prefetchPjaxUrl(url, priority) {
    var key = getPjaxCacheKey(url)
    var cached = __pjaxCache.get(key)
    if (cached && Date.now() - cached.at <= __pjaxCacheTtlMs) return
    if (__pjaxInFlight[key]) return
    // 预取失败不影响当前页，下次点击仍会正常请求。
    return requestPjaxHtml(url, priority).catch(function ignorePrefetchError() {})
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

/** 恢复标题、元数据及页面独有的样式，公共样式始终留在原位。 */
function syncSnapshotHead(snapshot) {
    document.title = snapshot.title
    for (var i = 0; i < __pjaxMetaSelectors.length; i += 1) {
        var selector = __pjaxMetaSelectors[i]
        var value = snapshot.metas[selector]
        syncMetaValue(value === undefined ? null : value, selector, selector.indexOf('article:') !== -1)
    }

    var pageStyle = document.getElementById('page-inline-css')
    if (!snapshot.pageCss) {
        if (pageStyle) pageStyle.remove()
        return
    }
    if (!pageStyle) {
        pageStyle = document.createElement('style')
        pageStyle.id = 'page-inline-css'
        document.head.appendChild(pageStyle)
    }
    if (pageStyle.textContent !== snapshot.pageCss) pageStyle.textContent = snapshot.pageCss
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
    var root = document.getElementById('swup')
    if (!root) return
    if (__pjaxLoadingTimer) {
        window.clearTimeout(__pjaxLoadingTimer)
        __pjaxLoadingTimer = null
    }

    if (isLoading) {
        __pjaxLoadingTimer = window.setTimeout(function() {
            root.classList.add('is-pjax-loading')
        }, 120)
        return
    }

    root.classList.remove('is-pjax-loading')
}

/**
 * 取消正在进行的渐进回顶动画并清理中断监听，避免与用户手势或切页冲突
 */
function cancelScrollToTop() {
    if (typeof __scrollTopCancel === 'function') {
        var stop = __scrollTopCancel
        __scrollTopCancel = null
        stop()
    }
}

/**
 * 渐进平滑返回页面顶部：按滚动距离自适应 260~480ms（长文不拖沓），支持手势随时打断
 */
function scrollToTop() {
    cancelScrollToTop()
    var start = window.scrollY || document.documentElement.scrollTop || 0
    if (start <= 0) return

    // 尊重系统减少动态效果设置，直接回顶
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        window.__isProgrammaticScroll = true
        window.scrollTo(0, 0)
        window.__isProgrammaticScroll = false
        return
    }

    var duration = Math.min(480, Math.max(260, Math.round(start * 0.06 + 220)))
    var startTime = 0
    var rafId = 0

    var finish = function() {
        if (rafId) {
            window.cancelAnimationFrame(rafId)
            rafId = 0
        }
        window.removeEventListener('wheel', onUserInterrupt)
        window.removeEventListener('touchstart', onUserInterrupt)
        window.removeEventListener('pointerdown', onUserInterrupt)
        window.__isProgrammaticScroll = false
        __scrollTopCancel = null
    }

    var onUserInterrupt = function() {
        finish()
    }

    __scrollTopCancel = finish
    window.__isProgrammaticScroll = true
    window.addEventListener('wheel', onUserInterrupt, { passive: true })
    window.addEventListener('touchstart', onUserInterrupt, { passive: true })
    window.addEventListener('pointerdown', onUserInterrupt, { passive: true })

    var step = function(now) {
        if (!startTime) startTime = now
        var progress = Math.min(1, (now - startTime) / duration)
        // 使用 cubic ease-out：前段快速收拢距离，接近顶部柔和减速停稳
        var eased = 1 - Math.pow(1 - progress, 3)
        var nextY = Math.round(start * (1 - eased))
        window.scrollTo(0, nextY)

        if (progress < 1 && nextY > 0) {
            rafId = window.requestAnimationFrame(step)
            return
        }
        window.scrollTo(0, 0)
        finish()
    }

    rafId = window.requestAnimationFrame(step)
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
    // 等浏览器自然完成首帧布局后再读取 scrollY，彻底消除首屏 800ms+ 强制同步回流
    runAfterFirstPaint(button.__toggleBackToTop)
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
            cancelPendingNavigation()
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
 * 按 ID 幂等动态加载外部脚本，多个调用方共用同一次下载
 * @param {string} id 脚本 DOM ID
 * @param {string} src 脚本地址
 * @param {string} [priority] 可选的下载优先级，装饰性脚本使用 low
 * @returns {Promise<void>} 加载完成 Promise
 */
function ensureScriptOnce(id, src, priority) {
    // 脚本下载期间复用同一个节点和加载结果。
    return new Promise(function loadScript(resolve, reject) {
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
        script.async = true
        if (priority) script.fetchPriority = priority
        script.src = src
        // 标记已下载的模块，后续页面可以直接使用。
        script.addEventListener('load', function markLoaded() {
            script.setAttribute('data-loaded', '1')
            resolve()
        }, { once: true })
        // 失败的节点不能留在页面上，否则下一次请求会一直等不到事件。
        script.addEventListener('error', function removeFailedScript(error) {
            script.remove()
            reject(error)
        }, { once: true })
        document.head.appendChild(script)
    })
}

/** 画布边界由主题样式固定，组件挂载后只显示一次，避免反复测量布局。 */
function revealLive2DWidget() {
    // 组件分块异步挂载，找到容器后立即停止观察。
    function revealWidget() {
        var widget = document.getElementById('live2d-widget')
        if (!widget) return
        observer.disconnect()
        window.clearTimeout(stopTimer)
        widget.classList.add('live2d-ready')
    }

    var observer = new MutationObserver(revealWidget)
    // 分块下载失败时也要释放监听。成功挂载会立即取消该定时器。
    var stopTimer = window.setTimeout(function stopWatchingWidget() {
        observer.disconnect()
    }, 120000)
    observer.observe(document.body, { childList: true })
    revealWidget()
}

/**
 * 判断当前环境是否需要加载 Live2D（手机、平板、极弱网及省流量跳过；慢 3G 延后加载而非禁用）
 * @returns {boolean} 是否加载 Live2D
 */
function shouldLoadLive2D() {
    if (!__live2dOptions || !__live2dOptions.enable) return false
    if (!__live2dOptions.script || !__live2dOptions.model) return false
    if (__compactViewport.matches) return false
    if (document.visibilityState === 'hidden') return false
    var tier = getNetworkTier()
    return tier === 'fast' || tier === 'slow'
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
 * 首屏绘制后由浏览器低优先级预加载分块、模型和贴图。
 * 页面不读取二进制响应，组件可直接消费与实际请求类型一致的预加载资源。
 */
function warmLive2DAssets(preload) {
    for (var i = 0; i < preload.length; i += 1) {
        var asset = preload[i]
        var link = document.createElement('link')
        link.rel = 'preload'
        link.as = asset.as
        link.href = asset.href
        link.fetchPriority = 'low'
        // 模型由 XHR 获取，纹理由匿名跨域图片加载。脚本分块使用普通 script。
        if (asset.as !== 'script') link.crossOrigin = 'anonymous'
        document.head.appendChild(link)
    }
}

/** 只在首次页面绘制后启动小猫（慢 3G 下延后至空闲期），不参与正文、切页的等待链。 */
function initLive2D() {
    if (__live2dLoading || !shouldLoadLive2D()) return
    var options = __live2dOptions
    if (options.once && window.__live2dInitialized) return

    var startLoading = function() {
        if (__live2dLoading || !shouldLoadLive2D()) return
        if (options.once && window.__live2dInitialized) return
        // 主脚本下载的同时预热所需资源，任意一项较慢都不会推迟调用 init。
        __live2dLoading = true
        warmLive2DAssets(options.preload)
        ensureScriptOnce('live2d-widget-script', options.script, 'low').then(function mountLive2D() {
            // 下载期间切到后台时暂停初始化，用户回到当前页后继续。
            if (document.hidden) {
                document.addEventListener('visibilitychange', mountLive2D, { once: true })
                return
            }
            if (!shouldLoadLive2D() || document.getElementById('live2d-widget')) return

            // 使用配置中的固定尺寸，挂载时无需读取布局或轮询画布大小。
            document.documentElement.style.setProperty('--live2d-widget-width', options.width + 'px')
            document.documentElement.style.setProperty('--live2d-widget-height', options.height + 'px')
            window.L2Dwidget.init({
                model: { jsonPath: options.model },
                display: {
                    position: options.position,
                    width: options.width,
                    height: options.height,
                    hOffset: options.hOffset,
                    vOffset: options.vOffset
                },
                mobile: { show: options.mobile, scale: options.scale },
                react: {
                    opacityDefault: options.opacityDefault,
                    opacityOnHover: options.opacityOnHover
                }
            })
            window.__live2dInitialized = true
            revealLive2DWidget()
        }).catch(function reportWidgetError(error) {
            console.warn('小猫加载失败', error)
        }).finally(function resumePagePrefetch() {
            // 主脚本结束后恢复后台队列。用户主动点击或悬停始终可直接请求。
            __live2dLoading = false
            warmPjaxLinkCache()
        })
    }

    if (getNetworkTier() === 'slow') {
        scheduleIdle(startLoading, 3000, 1500)
        return
    }
    startLoading()
}

/**
 * 等待图片在浏览器中完成解码，设置超时兜底避免异常阻塞
 * @param {HTMLImageElement} img 需要等待解码的图片元素
 * @param {number} timeoutMs 最大等待毫秒数
 * @returns {Promise<void>} 解码就绪或超时后的 Promise
 */
function waitForImageDecode(img, timeoutMs) {
    if (!img) return Promise.resolve()
    var loadReady = (img.complete && img.naturalWidth > 0)
        ? Promise.resolve()
        : new Promise(function(resolve) {
            var done = function() {
                img.removeEventListener('load', done)
                img.removeEventListener('error', done)
                resolve()
            }
            img.addEventListener('load', done, { once: true })
            img.addEventListener('error', done, { once: true })
        })

    var decodeReady = loadReady.then(function decodeLoadedImage() {
        if (typeof img.decode === 'function') {
            return img.decode().catch(function() {})
        }
        return undefined
    })

    if (!timeoutMs) return decodeReady
    return Promise.race([
        decodeReady,
        new Promise(function(resolve) { window.setTimeout(resolve, timeoutMs) })
    ])
}

/**
 * 立刻销毁当前图片放大层的节点与事件监听，防止切页后残留旧 DOM 引用
 * @param {Object|null} state 当前放大状态对象
 */
function cleanupImageZoomState(state) {
    if (!state) return
    if (state.openTimer) {
        window.clearTimeout(state.openTimer)
        state.openTimer = null
    }
    if (state.closeTimer) {
        window.clearTimeout(state.closeTimer)
        state.closeTimer = null
    }
    if (state.onKeydown) document.removeEventListener('keydown', state.onKeydown)
    if (state.onWheel) window.removeEventListener('wheel', state.onWheel)
    if (state.onTouchMove) window.removeEventListener('touchmove', state.onTouchMove)
    if (state.onScroll) window.removeEventListener('scroll', state.onScroll)
    if (state.onResize) window.removeEventListener('resize', state.onResize)

    // 先恢复原图可见再移除放大层，保证关闭瞬间零闪烁
    if (state.target) {
        state.target.classList.remove('img-zoom-source-hidden')
    }
    if (state.closeBtn && state.closeBtn.parentNode) {
        state.closeBtn.parentNode.removeChild(state.closeBtn)
    }
    if (state.stage && state.stage.parentNode) {
        state.stage.parentNode.removeChild(state.stage)
    }
    if (state.backdrop && state.backdrop.parentNode) {
        state.backdrop.parentNode.removeChild(state.backdrop)
    }
    document.body.classList.remove('zoom-preview-open')
    if (__imageZoomState === state) {
        __imageZoomState = null
    }
}

/**
 * 关闭当前图片放大预览，支持动画平滑收回或切页时即时销毁
 * @param {boolean} immediate 是否跳过动画立即回收（用于 PJAX 切页）
 */
function closeImageZoom(immediate) {
    var state = __imageZoomState
    if (!state) {
        __imageZoomToken += 1
        return
    }

    __imageZoomToken += 1
    if (immediate) {
        cleanupImageZoomState(state)
        return
    }
    if (state.closing) return
    state.closing = true

    if (state.openTimer) {
        window.clearTimeout(state.openTimer)
        state.openTimer = null
    }

    var stage = state.stage
    var backdrop = state.backdrop
    var closeBtn = state.closeBtn
    var target = state.target
    var openRect = state.openRect

    if (backdrop) {
        backdrop.classList.remove('is-open')
        backdrop.style.pointerEvents = 'none'
    }
    if (closeBtn) {
        closeBtn.classList.remove('is-open')
        closeBtn.style.pointerEvents = 'none'
    }
    if (stage) {
        stage.style.pointerEvents = 'none'
    }

    // 若原图仍在文档中，动态计算其最新视口位置以精准收回（兼容轻微滚动与悬停缩放还原）
    if (stage && target && target.isConnected && openRect && openRect.width > 0) {
        var targetRect = target.getBoundingClientRect()
        var backDx = (targetRect.left + targetRect.width / 2) - (openRect.left + openRect.width / 2)
        var backDy = (targetRect.top + targetRect.height / 2) - (openRect.top + openRect.height / 2)
        var backScale = targetRect.width > 0 ? (targetRect.width / openRect.width) : 1
        stage.style.transform = 'translate3d(' + backDx + 'px, ' + backDy + 'px, 0) scale(' + backScale + ')'
    } else if (stage) {
        stage.style.transform = 'translate3d(0, 0, 0) scale(1)'
    }

    var finished = false
    var finishClose = function() {
        if (finished) return
        finished = true
        if (stage) stage.removeEventListener('transitionend', onCloseTransitionEnd)
        cleanupImageZoomState(state)
    }
    var onCloseTransitionEnd = function(event) {
        if (event.target === stage && event.propertyName === 'transform') {
            finishClose()
        }
    }

    if (stage) {
        stage.addEventListener('transitionend', onCloseTransitionEnd)
    }
    // 兜底定时器确保 reduced-motion 或零位移场景也能稳定完成清理
    state.closeTimer = window.setTimeout(finishClose, 340)
}

/**
 * 在放大层打开完成后，按需后台解码并叠加高清无损 WebP 图层，避免替换 src 引发闪烁
 * @param {Object} state 当前放大状态对象
 */
function upgradeZoomToHdImage(state) {
    if (!state || state.closing || state.token !== __imageZoomToken) return
    if (!state.target || !state.target.isConnected || !state.stage) return
    if (getNetworkTier() !== 'fast') return

    var hdSrc = state.target.getAttribute('data-hd-src')
    if (!hdSrc) return

    var resolvedHdSrc = ''
    try {
        resolvedHdSrc = new URL(hdSrc, window.location.href).href
    } catch (err) {
        resolvedHdSrc = hdSrc
    }
    if (!resolvedHdSrc || resolvedHdSrc === state.baseSrc) return

    var token = state.token
    var hdImg = document.createElement('img')
    hdImg.className = 'img-zoom-hd'
    hdImg.decoding = 'async'
    hdImg.alt = ''
    hdImg.src = resolvedHdSrc

    // 等待下载与 GPU 解码彻底完成后再挂载叠放，底层 baseImg 始终保留不消失
    waitForImageDecode(hdImg, 0).then(function mountHdLayer() {
        if (state.closing || state.token !== token || __imageZoomState !== state) return
        if (!hdImg.complete || hdImg.naturalWidth === 0 || !state.stage.isConnected) return
        state.stage.appendChild(hdImg)
        // 强制提交初始 opacity:0 状态，立即平滑淡入高清图层且不依赖后台标签可能暂停的 rAF
        void hdImg.offsetWidth
        hdImg.classList.add('is-ready')
    })
}

/**
 * 原生零闪烁图片放大预览：解码就绪后再隐藏原图，结合真实原图尺寸计算居中缩放并支持无感叠放高清图
 * @param {HTMLImageElement} target 被点击的正文图片节点
 */
function openImageZoom(target) {
    if (!target || !target.isConnected) return
    if (__imageZoomState) {
        closeImageZoom(false)
        return
    }

    var baseSrc = target.currentSrc || target.src
    if (!baseSrc) return

    var token = ++__imageZoomToken
    var baseImg = document.createElement('img')
    baseImg.className = 'img-zoom-base'
    baseImg.decoding = 'sync'
    baseImg.alt = target.alt || ''
    baseImg.src = baseSrc

    // 先确保克隆层已在 GPU 解码就绪再隐藏原图，彻底消除点击瞬间黑闪
    waitForImageDecode(baseImg, 120).then(function launchZoomAnimation() {
        if (token !== __imageZoomToken || __imageZoomState || !target.isConnected) return

        var rect = target.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return

        var viewportW = document.documentElement.clientWidth || window.innerWidth
        var viewportH = document.documentElement.clientHeight || window.innerHeight
        var margin = viewportW <= 600 ? 12 : 24
        var maxW = Math.max(1, viewportW - margin * 2)
        var maxH = Math.max(1, viewportH - margin * 2)

        // 优先取 HTML 原始像素宽高，避免 <picture> + sizes 的密度修正 naturalWidth 导致桌面端缩成 scale(1)
        var attrW = parseInt(target.getAttribute('width'), 10) || 0
        var attrH = parseInt(target.getAttribute('height'), 10) || 0
        var isSvg = /\.svg(?:$|[?#])/i.test(baseSrc)
        var intrinsicW = isSvg ? maxW : Math.max(attrW, target.naturalWidth || 0)
        var intrinsicH = isSvg ? maxH : Math.max(attrH, target.naturalHeight || 0)

        var capW = intrinsicW > 0 ? Math.min(Math.max(rect.width, intrinsicW), maxW) : maxW
        var capH = intrinsicH > 0 ? Math.min(Math.max(rect.height, intrinsicH), maxH) : maxH
        var scale = Math.min(capW / rect.width, capH / rect.height)
        if (!isFinite(scale) || scale <= 0) scale = 1

        var dx = viewportW / 2 - (rect.left + rect.width / 2)
        var dy = viewportH / 2 - (rect.top + rect.height / 2)

        var backdrop = document.createElement('div')
        backdrop.className = 'img-zoom-backdrop'
        backdrop.setAttribute('aria-hidden', 'true')

        var stage = document.createElement('div')
        stage.className = 'img-zoom-stage'
        stage.setAttribute('role', 'dialog')
        stage.setAttribute('aria-modal', 'true')
        stage.setAttribute('aria-label', target.alt ? '图片预览：' + target.alt : '图片预览')
        stage.style.left = rect.left + 'px'
        stage.style.top = rect.top + 'px'
        stage.style.width = rect.width + 'px'
        stage.style.height = rect.height + 'px'
        stage.style.transform = 'translate3d(0, 0, 0) scale(1)'
        stage.appendChild(baseImg)

        var closeBtn = document.createElement('button')
        closeBtn.type = 'button'
        closeBtn.className = 'img-zoom-close'
        closeBtn.setAttribute('aria-label', '关闭图片预览')
        closeBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>'

        var startScrollX = window.scrollX || window.pageXOffset || 0
        var startScrollY = window.scrollY || window.pageYOffset || 0
        var scrollKeys = {
            ' ': true,
            Spacebar: true,
            PageUp: true,
            PageDown: true,
            End: true,
            Home: true,
            ArrowUp: true,
            ArrowDown: true
        }
        var state = {
            token: token,
            target: target,
            baseSrc: baseImg.src,
            backdrop: backdrop,
            stage: stage,
            closeBtn: closeBtn,
            openRect: rect,
            closing: false,
            openTimer: null,
            closeTimer: null,
            onKeydown: null,
            onWheel: null,
            onTouchMove: null,
            onScroll: null,
            onResize: null
        }

        // 预览期间拦截滚轮、触控滑动、滚动快捷键以及滚动条拖动，不改 overflow 避免 0px 布局抖动
        state.onKeydown = function(event) {
            if (event.key === 'Escape' || event.key === 'Esc' || event.keyCode === 27) {
                event.preventDefault()
                closeImageZoom(false)
                return
            }
            if (scrollKeys[event.key]) {
                event.preventDefault()
            }
        }
        state.onWheel = function(event) {
            event.preventDefault()
        }
        state.onTouchMove = function(event) {
            event.preventDefault()
        }
        state.onScroll = function() {
            if (state.closing) return
            var curX = window.scrollX || window.pageXOffset || 0
            var curY = window.scrollY || window.pageYOffset || 0
            if (curX !== startScrollX || curY !== startScrollY) {
                window.scrollTo(startScrollX, startScrollY)
            }
        }
        state.onResize = function() {
            closeImageZoom(false)
        }

        backdrop.addEventListener('click', function() { closeImageZoom(false) })
        stage.addEventListener('click', function() { closeImageZoom(false) })
        closeBtn.addEventListener('click', function(event) {
            event.stopPropagation()
            closeImageZoom(false)
        })
        document.addEventListener('keydown', state.onKeydown)
        window.addEventListener('wheel', state.onWheel, { passive: false })
        window.addEventListener('touchmove', state.onTouchMove, { passive: false })
        window.addEventListener('scroll', state.onScroll, { passive: true })
        window.addEventListener('resize', state.onResize)

        __imageZoomState = state
        document.body.appendChild(backdrop)
        document.body.appendChild(stage)
        document.body.appendChild(closeBtn)
        // baseImg 已完成解码且覆盖在原图完全一致的像素位置上，此时隐藏原图无缝衔接
        target.classList.add('img-zoom-source-hidden')
        document.body.classList.add('zoom-preview-open')

        // 强制提交首帧起始几何状态，立即启动 GPU 过渡动画（无需等待可能被节流的 rAF）
        void stage.offsetWidth

        var openedDone = false
        var handleOpened = function() {
            if (openedDone) return
            openedDone = true
            stage.removeEventListener('transitionend', onOpenTransitionEnd)
            if (state.openTimer) {
                window.clearTimeout(state.openTimer)
                state.openTimer = null
            }
            upgradeZoomToHdImage(state)
        }
        var onOpenTransitionEnd = function(event) {
            if (event.target === stage && event.propertyName === 'transform') {
                handleOpened()
            }
        }
        stage.addEventListener('transitionend', onOpenTransitionEnd)
        state.openTimer = window.setTimeout(handleOpened, 340)

        backdrop.classList.add('is-open')
        closeBtn.classList.add('is-open')
        stage.style.transform = 'translate3d(' + dx + 'px, ' + dy + 'px, 0) scale(' + scale + ')'
    })
}

/**
 * 为图片地址附加或更新 retry 查询参数，防止浏览器复用失败响应缓存
 * @param {string} rawUrl 原始图片地址
 * @param {number} attempt 第几次重试
 * @returns {string} 带重试参数的地址
 */
function appendRetryQuery(rawUrl, attempt) {
    if (!rawUrl) return ''
    try {
        var parsed = new URL(rawUrl, window.location.origin)
        parsed.searchParams.set('retry', String(attempt))
        return parsed.origin === window.location.origin
            ? parsed.pathname + parsed.search + parsed.hash
            : parsed.href
    } catch (err) {
        var clean = rawUrl.replace(/([?&])retry=\d+(&?)/, function(_, sep, tail) {
            return tail ? sep : ''
        }).replace(/[?&]$/, '')
        return clean + (clean.indexOf('?') === -1 ? '?retry=' : '&retry=') + attempt
    }
}

/**
 * 重新发起单张正文图片的加载请求，弱网重试时优先降档到 760w 小尺寸源提高成功率
 * @param {HTMLImageElement} img 失败的图片节点
 * @param {boolean} preferLowSrc 是否强制使用小尺寸 WebP 源
 */
function retryPostImage(img, preferLowSrc) {
    if (!img || !img.isConnected) return
    var attempt = parseInt(img.dataset.retrySeq || '0', 10) + 1
    img.dataset.retrySeq = String(attempt)
    img.classList.remove('is-img-error')
    if (img.getAttribute('title') === '图片加载失败，点击重试') {
        img.removeAttribute('title')
    }

    var picture = img.parentElement && img.parentElement.tagName === 'PICTURE' ? img.parentElement : null
    if (picture) {
        var source = picture.querySelector('source[type="image/webp"]')
        if (source) {
            var targetSrc = (preferLowSrc && source.getAttribute('data-low-src')) ||
                source.getAttribute('data-low-src') ||
                (source.getAttribute('srcset') || '').split(',')[0].trim().split(/\s+/)[0]
            if (targetSrc) {
                source.removeAttribute('sizes')
                source.setAttribute('srcset', appendRetryQuery(targetSrc, attempt))
            }
        }
    }

    var fallbackSrc = img.getAttribute('data-orig-src') || img.getAttribute('src') || ''
    if (fallbackSrc) {
        if (!img.getAttribute('data-orig-src')) {
            img.setAttribute('data-orig-src', fallbackSrc)
        }
        img.setAttribute('src', appendRetryQuery(fallbackSrc, attempt))
    }
}

/**
 * 适配当前页面的正文图片：已加载图片去占位底色；弱网下锁定 760w 小档并暂停放大自动拉原图
 */
function preparePostImages() {
    var images = document.querySelectorAll('#swup .post-content img')
    if (!images || !images.length) return

    var tier = getNetworkTier()
    var isConstrained = tier === 'slow' || tier === 'poor'

    for (var i = 0; i < images.length; i += 1) {
        var img = images[i]
        if (img.complete && img.naturalWidth > 0) {
            img.classList.add('is-img-loaded')
        } else if (img.complete && img.naturalWidth === 0 && img.getAttribute('src') &&
            tier !== 'offline' && !img.dataset.retryCount) {
            // 兼容脚本尚未执行前就已因弱网加载失败的图片，立刻触发一次降档重试
            img.dataset.retryCount = '1'
            retryPostImage(img, true)
        }

        var picture = img.parentElement && img.parentElement.tagName === 'PICTURE' ? img.parentElement : null
        var source = picture ? picture.querySelector('source[data-low-src]') : null

        if (isConstrained) {
            // 弱网下高分屏手机也强制使用 760w 小图，避免并发拉取大图超时
            if (source && !source.getAttribute('data-full-srcset')) {
                source.setAttribute('data-full-srcset', source.getAttribute('srcset') || '')
                source.setAttribute('srcset', source.getAttribute('data-low-src'))
                source.removeAttribute('sizes')
            }
        } else if (source && source.getAttribute('data-full-srcset')) {
            source.setAttribute('srcset', source.getAttribute('data-full-srcset'))
            source.setAttribute('sizes', '(max-width: 820px) 90vw, 720px')
            source.removeAttribute('data-full-srcset')
        }
    }
}

/**
 * 全局捕获正文图片的加载成功与弱网失败事件：自动错峰退避重试最多 2 次，并在重连后恢复失败图片
 */
function initImageRecovery() {
    if (__imageRecoveryBound) return

    // 图片 load/error 不冒泡，在捕获阶段单点监听兼容 PJAX 且零节点泄漏
    document.addEventListener('load', function onPostImageLoad(event) {
        var target = event.target
        if (!target || target.tagName !== 'IMG') return
        if (!target.closest || !target.closest('.post-content')) return
        target.classList.add('is-img-loaded')
        target.classList.remove('is-img-error')
        delete target.dataset.retryCount
        if (target.getAttribute('title') === '图片加载失败，点击重试') {
            target.removeAttribute('title')
        }
    }, true)

    document.addEventListener('error', function onPostImageError(event) {
        var target = event.target
        if (!target || target.tagName !== 'IMG') return
        if (!target.closest || !target.closest('.post-content')) return

        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            target.classList.add('is-img-error')
            target.setAttribute('title', '图片加载失败，点击重试')
            return
        }

        var count = parseInt(target.dataset.retryCount || '0', 10)
        if (count < __imageRetryMax) {
            target.dataset.retryCount = String(count + 1)
            // 错峰退避并叠加随机抖动，避免多张失败图片同时重试再次挤爆弱网
            var baseDelay = __imageRetryDelays[count] || 3500
            var delay = baseDelay + Math.round(Math.random() * 500)
            window.setTimeout(function scheduledImageRetry() {
                if (!target.isConnected) return
                if (target.complete && target.naturalWidth > 0) return
                retryPostImage(target, true)
            }, delay)
            return
        }

        target.classList.add('is-img-error')
        target.setAttribute('title', '图片加载失败，点击重试')
    }, true)

    // 离线恢复在线时，自动重拉当前页所有加载失败的图片
    window.addEventListener('online', function recoverFailedImages() {
        var failed = document.querySelectorAll('#swup .post-content img.is-img-error')
        for (var i = 0; i < failed.length; i += 1) {
            failed[i].dataset.retryCount = '0'
            retryPostImage(failed[i], true)
        }
    })

    __imageRecoveryBound = true
}

/**
 * 使用全局事件委托实现正文图片点击放大：断图点击优先重试，正常图即时零闪烁放大
 */
function initImagePreviewDelegate() {
    if (__imagePreviewBound) return

    document.addEventListener('click', function(event) {
        var target = event.target
        if (!target || target.tagName !== 'IMG') return
        if (!target.closest || !target.closest('.post-content')) return
        if (target.closest('a')) return

        // 弱网加载失败的图片：点击时直接触发单张重试，不弹出放大层
        if (target.classList.contains('is-img-error')) {
            event.preventDefault()
            target.dataset.retryCount = '0'
            retryPostImage(target, true)
            return
        }

        // 未加载完成的图片不触发放大层，避免放大空白占位
        if (!target.complete || target.naturalWidth === 0) return

        event.preventDefault()
        target.classList.add('previewable-image')
        openImageZoom(target)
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

/** 仅在存在可见目录时加载交互，手机和平板不请求目录脚本。 */
function syncPostToc() {
    if (typeof __postTocCleanup === 'function') {
        __postTocCleanup()
        __postTocCleanup = null
    }

    if (__compactViewport.matches) return
    var region = document.querySelector('.post-toc-region')
    if (!region) return

    // 快速切页或横竖屏切换后，旧回调不可绑定新的目录。
    function bindCurrentToc() {
        if (!region.isConnected || __compactViewport.matches || __postTocCleanup) return
        __postTocCleanup = window.initPostToc(region)
    }

    if (window.initPostToc) {
        bindCurrentToc()
        return
    }
    ensureScriptOnce('post-toc-script', __themeAssets.postToc)
        .then(bindCurrentToc)
        .catch(function reportTocError(error) {
            console.warn('文章目录交互加载失败', error)
        })
}

/**
 * 初始化当前页面级功能（首屏进入与每次 PJAX 切换后调用）
 */
function initPageFeatures() {
    // 仅登记模板，首屏不创建副本。离开当前页后仍可通过同一缓存命中。
    document.querySelectorAll('template[data-pjax-tag]').forEach(function registerTag(template) {
        var key = getPjaxCacheKey(createPjaxUrl(template.dataset.pjaxTag))
        if (key && !__pjaxCache.has(key)) setPjaxCache(key, template)
        template.remove()
    })
    updateNavActiveState()
    if (window.initGiscus) window.initGiscus()
    initHeadingAnchors()
    preparePostImages()
    syncPostToc()
    initVercountVisibility()
    initVercount()
    if (__pjaxBound) schedulePagePrefetch()
}

/** 后台最多同时下载两个页面（慢网串行 1 个），实际点击仍直接使用导航请求。 */
function warmPjaxLinkCache() {
    if (__live2dLoading) return
    var limit = getNetworkTier() === 'slow' ? 1 : 2
    while (__pjaxWarmActive < limit && __pjaxWarmQueue.length && shouldPrefetchPjax()) {
        var url = __pjaxWarmQueue.shift()
        var request = prefetchPjaxUrl(url, 'low')
        if (!request) continue
        __pjaxWarmActive += 1
        // 释放名额后从当前页面的队列中继续取任务。
        request.then(function releaseSlot() {
            __pjaxWarmActive -= 1
            warmPjaxLinkCache()
        })
    }
}

/** 仅收集当前页中不同的站内链接，已内联的标签不占用预取名额。 */
function queuePageLinks(selector, limit) {
    var links = document.querySelectorAll(selector)
    var seen = new Set()
    for (var i = 0; i < links.length && seen.size < limit; i += 1) {
        if (!isPjaxEligibleLink(links[i])) continue
        var url = createPjaxUrl(links[i].href)
        var key = getPjaxCacheKey(url)
        if (getRouteKeyFromUrl(url) === __pjaxCurrentPath || seen.has(key)) continue
        var cached = __pjaxCache.get(key)
        if (cached && cached.snapshot.content) continue
        seen.add(key)
        __pjaxWarmQueue.push(url)
    }
}

/** 每次切页或可见性变化都丢弃旧任务，首帧显示后再按网络档位安排当前页预取。 */
function schedulePagePrefetch() {
    if (__pjaxWarmCancel) __pjaxWarmCancel()
    var queue = []
    __pjaxWarmQueue = queue
    if (!shouldPrefetchPjax()) return

    // 慢网下仅串行准备顶栏与未内联标签，不再自动后台拉取文章以免和当前图片抢带宽。
    runAfterFirstPaint(function prepareLinks() {
        if (queue !== __pjaxWarmQueue || !shouldPrefetchPjax()) return
        queuePageLinks('.site-header .nav-list-link', 4)
        queuePageLinks('#swup .post-tag', 2)
        warmPjaxLinkCache()
        if (getNetworkTier() !== 'fast') return
        __pjaxWarmCancel = scheduleIdle(function prepareArticles() {
            __pjaxWarmCancel = null
            if (getNetworkTier() !== 'fast') return
            queuePageLinks('#swup .post-title-link', 2)
            warmPjaxLinkCache()
        }, 1500, 200)
    })
}

/** 顶栏悬停、触屏按下和键盘聚焦立即预取，划过文章列表时仍防抖。 */
function initPjaxPrefetch() {
    if (__pjaxPrefetchBound) return

    // 只在进入链接本身时触发，忽略图标等子元素之间的移动。
    function onIntent(event) {
        var hover = event.type === 'pointerover'
        if (hover && event.pointerType && event.pointerType !== 'mouse') return
        if (event.button > 0 || !shouldPrefetchPjax()) return
        var link = event.target.closest('a')
        if (!link || (hover && link.contains(event.relatedTarget))) return
        if (!isPjaxEligibleLink(link)) return

        var url = createPjaxUrl(link.href)
        if (getRouteKeyFromUrl(url) === __pjaxCurrentPath) return
        clearTimeout(__pjaxHoverTimer)
        if (!hover || link.matches('.nav-list-link, .post-tag')) {
            prefetchPjaxUrl(url, 'high')
            return
        }

        // 列表链接必须仍被鼠标指向，防止快速扫过时下载无关文章。
        __pjaxHoverTimer = window.setTimeout(function prefetchHoveredArticle() {
            if (link.matches(':hover') && shouldPrefetchPjax()) prefetchPjaxUrl(url, 'low')
        }, 40)
    }

    document.addEventListener('pointerdown', onIntent, { passive: true })
    document.addEventListener('pointerover', onIntent, { passive: true })
    document.addEventListener('focusin', onIntent)
    __pjaxPrefetchBound = true
}

/** 让之前的请求、超时任务和加载态同时失效，包括下一次导航命中缓存时。 */
function cancelPendingNavigation() {
    __pjaxNavigationId += 1
    window.clearTimeout(__pjaxNavigationTimer)
    __pjaxNavigationTimer = null
    setPjaxLoading(false)
}

/** 在同一次更新中替换正文和页脚，保留顶栏和已初始化的小猫。 */
function swapPjaxContainers(snapshot) {
    var root = document.getElementById('swup')
    var main = document.importNode(snapshot.mainNode, true)
    var footer = document.importNode(snapshot.footerNode, true)
    // 切页时立刻回收图片放大层与未完成的回顶动画，避免保留已离开的文章节点树。
    cancelScrollToTop()
    closeImageZoom(true)
    closeAllWxQrcodePopovers(null)
    footer.appendChild(root.querySelector(':scope > footer > .copyright'))
    syncSnapshotHead(snapshot)
    root.replaceChildren(main, footer)
}

/** 只让最近一次导航更新历史、当前页和滚动位置。 */
function applyPjaxNavigation(nextUrl, snapshot, navigationId, options) {
    if (navigationId !== __pjaxNavigationId) return false
    swapPjaxContainers(snapshot)
    if (options.push !== false) window.history.pushState({}, '', nextUrl.href)
    __pjaxCurrentPath = getRouteKeyFromUrl(nextUrl)
    initPageFeatures()
    if (!scrollToHash(nextUrl.hash)) window.scrollTo(0, 0)
    return true
}

/** 缓存命中直接切换，未命中时复用在途请求。旧请求不得重定向或清掉新请求的加载态。 */
function navigateWithPjax(url, options) {
    options = options || {}
    var nextUrl = createPjaxUrl(url)
    if (!nextUrl) {
        window.location.href = url
        return Promise.resolve(false)
    }

    cancelPendingNavigation()
    var navigationId = __pjaxNavigationId
    if (getRouteKeyFromUrl(nextUrl) === __pjaxCurrentPath && nextUrl.href === window.location.href) {
        if (!scrollToHash(nextUrl.hash)) window.scrollTo(0, 0)
        return Promise.resolve(true)
    }

    // 只有当前导航失败时才交还浏览器处理。
    function openNormally() {
        if (navigationId !== __pjaxNavigationId) return false
        cancelPendingNavigation()
        window.location.href = nextUrl.href
        return false
    }

    var cached = getCachedPjaxEntry(getPjaxCacheKey(nextUrl))
    if (cached) {
        try {
            return Promise.resolve(applyPjaxNavigation(nextUrl, cached, navigationId, options))
        } catch (error) {
            return Promise.resolve(openNormally())
        }
    }

    setPjaxLoading(true)
    var timeoutMs = getNetworkTier() === 'fast' ? __pjaxNavigationTimeoutMs : __pjaxSlowTimeoutMs
    __pjaxNavigationTimer = window.setTimeout(openNormally, timeoutMs)
    return requestPjaxHtml(nextUrl, 'high').then(function showPage(snapshot) {
        return applyPjaxNavigation(nextUrl, snapshot, navigationId, options)
    }).catch(openNormally).finally(function finishNavigation() {
        if (navigationId !== __pjaxNavigationId) return
        window.clearTimeout(__pjaxNavigationTimer)
        __pjaxNavigationTimer = null
        setPjaxLoading(false)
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

    var initialUrl = new URL(window.location.href)
    __pjaxCurrentPath = getRouteKeyFromUrl(initialUrl)
    initPjaxPrefetch()

    // 在后台打开的页面恢复可见时，补上首帧时跳过的资源。
    document.addEventListener('visibilitychange', function resumeVisiblePage() {
        if (!document.hidden && !__compactViewport.matches) runAfterFirstPaint(initLive2D)
        schedulePagePrefetch()
    })

    // 首屏显示后才复制初始页面。极早点击已经完成切换时，不把新页面写入旧地址。
    runAfterFirstPaint(function prepareNavigation() {
        var key = getPjaxCacheKey(initialUrl)
        if (__pjaxCurrentPath === getRouteKeyFromUrl(initialUrl) && !__pjaxCache.has(key)) {
            setPjaxCache(key, createPjaxSnapshot(document))
        }
    })

    document.addEventListener('click', function(event) {
        var link = event.target && event.target.closest ? event.target.closest('a') : null
        if (!shouldHandlePjaxLink(link, event)) return

        event.preventDefault()
        navigateWithPjax(link.getAttribute('href'), { push: true })
    })

    window.addEventListener('popstate', function() {
        var currentRouteKey = getRouteKeyFromUrl(new URL(window.location.href))
        if (__pjaxCurrentPath && currentRouteKey === __pjaxCurrentPath) {
            cancelPendingNavigation()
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
 * 在页面 load 完成后空闲期注册 Service Worker，实现弱网/离线秒开且不阻塞首屏渲染
 */
function initServiceWorker() {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
    var isSecure = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1'
    if (!isSecure) return

    var register = function() {
        scheduleIdle(function registerSwInIdle() {
            navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function() {})
        }, 3000, 1000)
    }

    if (document.readyState === 'complete') {
        register()
        return
    }
    window.addEventListener('load', register, { once: true })
}

/**
 * 全站入口初始化：只执行一次的全局委托与当前页交互初始化
 */
function initPage() {
    initBackToTop()
    initLogoScrollTop()
    initWxQrcodePopover()
    initImageRecovery()
    initImagePreviewDelegate()
    // 缩窄窗口时解绑目录，恢复桌面宽度后再按需启动小猫。
    __compactViewport.addEventListener('change', function syncDesktopFeatures() {
        syncPostToc()
        if (!__compactViewport.matches) runAfterFirstPaint(initLive2D)
    })
    initPjaxNavigation()
    // 正文先显示，小猫和自动预取错峰启动，页面交互不等待任何后台下载。
    if (!__compactViewport.matches) runAfterFirstPaint(initLive2D)
    initPageFeatures()
    initServiceWorker()
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initPage)
} else {
    initPage()
}
