/* 轻量原生 Service Worker：不可变资源 Cache-First，页面与 PJAX 数据短超时 Network-First */
var SW_VERSION = '__SW_VERSION__'
var STATIC_CACHE = 'blog-static-' + SW_VERSION
var PAGE_CACHE = 'blog-pages-' + SW_VERSION
var MAX_STATIC_ENTRIES = 80
var MAX_PAGE_ENTRIES = 32
var NETWORK_TIMEOUT_MS = 2200

/**
 * 判断同源请求是否属于带内容哈希的不可变静态资源
 * @param {URL} url 请求 URL 对象
 * @returns {boolean} 是否可采用 Cache-First
 */
function isImmutableAsset(url) {
    var pathname = url.pathname
    if (/^\/(?:images|live2d)\/.+\.webp$/i.test(pathname)) return true
    if (/^\/vendor\//i.test(pathname)) return true
    if (/^\/(?:js|css)\//i.test(pathname) && url.searchParams.has('v')) return true
    return false
}

/**
 * 判断同源请求是否属于页面 HTML 或 PJAX 轻量切页数据
 * @param {Request} request Fetch 请求对象
 * @param {URL} url 请求 URL 对象
 * @returns {boolean} 是否走短超时 Network-First
 */
function isDocumentOrPjax(request, url) {
    if (request.mode === 'navigate') return true
    if (/^\/pjax\/.+\.json$/i.test(url.pathname)) return true
    return false
}

/**
 * 将缓存容量控制在上限以内，按 FIFO 淘汰最早条目防止长期占用存储
 * @param {string} cacheName 缓存空间名
 * @param {number} maxEntries 最大允许条目数
 * @returns {Promise<void>}
 */
function trimCache(cacheName, maxEntries) {
    return caches.open(cacheName).then(function(cache) {
        return cache.keys().then(function(keys) {
            if (keys.length <= maxEntries) return
            var excess = keys.slice(0, keys.length - maxEntries)
            return Promise.all(excess.map(function(key) {
                return cache.delete(key)
            }))
        })
    }).catch(function() {})
}

/**
 * 带超时兜底的网络请求：超过指定毫秒仍无响应时优先返回本地缓存，同时后台继续刷新缓存
 * @param {Request} request 原始请求
 * @returns {Promise<Response>} 响应结果
 */
function networkFirstWithTimeout(request) {
    return caches.open(PAGE_CACHE).then(function(cache) {
        var settled = false
        var networkPromise = fetch(request).then(function(response) {
            if (response && response.ok && response.type === 'basic') {
                cache.put(request, response.clone()).then(function() {
                    trimCache(PAGE_CACHE, MAX_PAGE_ENTRIES)
                })
            }
            return response
        })

        return new Promise(function(resolve, reject) {
            var timer = setTimeout(function() {
                if (settled) return
                cache.match(request).then(function(cached) {
                    if (!settled && cached) {
                        settled = true
                        resolve(cached)
                    }
                })
            }, NETWORK_TIMEOUT_MS)

            networkPromise.then(function(response) {
                clearTimeout(timer)
                if (!settled) {
                    settled = true
                    resolve(response)
                }
            }).catch(function(error) {
                clearTimeout(timer)
                if (settled) return
                cache.match(request).then(function(cached) {
                    settled = true
                    if (cached) {
                        resolve(cached)
                    } else {
                        reject(error)
                    }
                })
            })
        })
    })
}

/**
 * 不可变静态资源 Cache-First 策略：命中本地零网络秒出，未命中再拉取并缓存
 * @param {Request} request 原始请求
 * @returns {Promise<Response>} 响应结果
 */
function cacheFirstImmutable(request) {
    return caches.open(STATIC_CACHE).then(function(cache) {
        return cache.match(request).then(function(cached) {
            if (cached) return cached
            return fetch(request).then(function(response) {
                if (response && response.ok && response.type === 'basic') {
                    cache.put(request, response.clone()).then(function() {
                        trimCache(STATIC_CACHE, MAX_STATIC_ENTRIES)
                    })
                }
                return response
            })
        })
    })
}

self.addEventListener('install', function() {
    self.skipWaiting()
})

self.addEventListener('activate', function(event) {
    event.waitUntil(
        caches.keys().then(function(names) {
            return Promise.all(names.map(function(name) {
                if (name !== STATIC_CACHE && name !== PAGE_CACHE) {
                    return caches.delete(name)
                }
            }))
        }).then(function() {
            return self.clients.claim()
        })
    )
})

self.addEventListener('fetch', function(event) {
    var request = event.request
    if (request.method !== 'GET') return

    var url = new URL(request.url)
    if (url.origin !== self.location.origin) return

    if (isImmutableAsset(url)) {
        event.respondWith(cacheFirstImmutable(request))
        return
    }

    if (isDocumentOrPjax(request, url)) {
        event.respondWith(networkFirstWithTimeout(request))
    }
})
