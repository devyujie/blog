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

/** 使用模板生成的侧栏刻度与标题，返回当前页面的事件清理函数。 */
function initPostToc(tocRegion) {
    var tocSystem = tocRegion.querySelector('.post-toc-system')
    var railList = tocRegion.querySelector('.post-toc-rail-list')
    var content = document.querySelector('.post-main .post-content')
    if (!tocSystem || !railList || !content) return

    // 直接关联侧栏链接和正文标题，不再依赖顶部目录的副本。
    var items = []
    var links = railList.querySelectorAll('.post-toc-rail-link')
    for (var k = 0; k < links.length; k += 1) {
        var link = links[k]
        var id = link.getAttribute('data-toc-target')
        var heading = document.getElementById(id)
        if (!heading) continue
        items.push({ id: id, railLi: link.parentElement, railLink: link, heading: heading })
    }

    if (!items.length) {
        tocRegion.style.display = 'none'
        return
    }

    var prefersReducedMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)').matches : false
    var scrollFrame = null
    // 沿用原有动画时长，重复点击只执行最后一次滚动。
    var smoothScrollTo = function(targetY, duration) {
        window.cancelAnimationFrame(scrollFrame)
        var start = window.scrollY || document.documentElement.scrollTop || 0
        var distance = targetY - start
        if (Math.abs(distance) < 1) return

        var startTime = null
        // 根据帧时间计算本次滚动位置。
        var step = function(timestamp) {
            if (!startTime) startTime = timestamp
            var progress = Math.min((timestamp - startTime) / duration, 1)
            var eased = 1 - Math.pow(1 - progress, 3)
            window.scrollTo(0, Math.round(start + distance * eased))
            if (progress < 1) {
                scrollFrame = window.requestAnimationFrame(step)
            }
        }

        scrollFrame = window.requestAnimationFrame(step)
    }

    // 将地址中的锚点对齐到固定顶栏下方。
    var alignToHash = function() {
        if (!window.location || !window.location.hash) return
        scrollToHash(window.location.hash)
    }

    var headingTops = []
    var lastActiveIndex = -1
    // 布局变化后重新记录标题位置，滚动时直接查表。
    var refreshHeadingTops = function() {
        headingTops = new Array(items.length)
        var scrollTop = window.scrollY || document.documentElement.scrollTop || 0
        for (var i = 0; i < items.length; i += 1) {
            headingTops[i] = items[i].heading.getBoundingClientRect().top + scrollTop
        }
    }

    // 根据正文滚动位置更新右侧目录的选中项。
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
            items[lastActiveIndex].railLi.classList.remove('is-active')
        } else {
            for (var i = 0; i < items.length; i += 1) {
                items[i].railLi.classList.remove('is-active')
            }
        }

        lastActiveIndex = activeIndex
        var active = items[activeIndex] || items[0]
        active.railLi.classList.add('is-active')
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
        if (!hint || !items.length) return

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

    // 取消尚未执行的提示显示与隐藏。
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

    // 同步提示内容及其相对刻度的位置。
    var syncHint = function() {
        if (hoverIndex < 0 || !railGeometry) return
        hint.textContent = items[hoverIndex].railLink.getAttribute('aria-label')
        hint.style.setProperty('--hint-y', railGeometry.centers[hoverIndex] + 'px')
    }

    // 显示指针当前所指的标题。
    var openHint = function() {
        if (hoverIndex < 0) return
        syncHint()
        tocSystem.classList.remove('is-hint-locked')
        tocSystem.classList.add('is-hint-open')
    }

    // 键盘焦点离开后才允许收起提示。
    var closeHint = function() {
        if (tocSystem.matches && tocSystem.matches(':focus-within')) return
        tocSystem.classList.remove('is-hint-open')
        tocSystem.classList.remove('is-hint-locked')
    }

    // 短暂停留后再显示提示，避免扫过时闪烁。
    var scheduleHintOpen = function() {
        if (hintLocked || hoverIndex < 0 || hintOpenTimer || tocSystem.classList.contains('is-hint-open')) return
        hintOpenTimer = window.setTimeout(function() {
            hintOpenTimer = null
            openHint()
        }, HINT_OPEN_DELAY)
    }

    // 经过相邻刻度时保留短暂的移动时间。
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

    // 根据缓存的刻度位置找到最近的标题。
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

    // 每帧只消费最新的指针位置。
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

    // 记录进入目录范围的鼠标或触控笔。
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

    // 离开窗口时恢复刻度并收起提示。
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

    // 键盘聚焦时同步展开标题提示。
    var onFocusIn = function(event) {
        if (!hint) return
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

    // 等焦点移动完成后再判断是否收起。
    var onFocusOut = function() {
        window.setTimeout(closeHint, 0)
    }

    // 目录点击只滚动正文，并保留可返回的锚点历史。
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

        clearHintTimers()
        hintLocked = true
        tocSystem.classList.remove('is-hint-open')
        tocSystem.classList.add('is-hint-locked')
    }

    // 通过单个事件委托处理全部目录项点击，不再为每个标题单独绑定 2 个监听器
    var itemById = Object.create(null)
    for (var m = 0; m < items.length; m += 1) {
        itemById[items[m].id] = items[m]
    }
    // 从事件目标找到对应的目录项。
    var onTocClick = function(event) {
        var link = event.target && event.target.closest ? event.target.closest('a[data-toc-target]') : null
        if (!link) return
        var item = itemById[link.getAttribute('data-toc-target')]
        if (!item) return
        navigateToItem(item, event)
    }

    // 将连续尺寸变化合并到同一帧处理。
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

    // 图片和样式加载完成后重新定位。
    var onLoad = function() {
        getHeaderHeight(true)
        refreshHeadingTops()
        refreshRailGeometry()
        updateActive(true)
        alignToHash()
    }

    // 与返回顶部按钮复用滚动监听器。
    var unregisterScroll = registerScrollHandler(function trackHeading() {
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

    // 切页或离开桌面宽度时终止未完成的滚动，避免旧文章影响新页面。
    function cleanupPostToc() {
        window.cancelAnimationFrame(scrollFrame)
        window.clearTimeout(hashTimer)
        for (var i = 0; i < contentImages.length; i += 1) {
            contentImages[i].removeEventListener('load', onResize)
            contentImages[i].removeEventListener('error', onResize)
        }
        setHoverIndex(-1)
        tocSystem.classList.remove('is-engaged', 'is-hint-open', 'is-hint-locked')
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
    var hashTimer = window.location.hash ? window.setTimeout(alignToHash, 0) : null
    return cleanupPostToc
}
