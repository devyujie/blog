// 仅在主题配置启用评论时加载。页面切换后只对当前文章的容器生效。
function initGiscus() {
    var container = document.getElementById('giscus-container')
    if (!container || !container.dataset.repo) return

    // 渲染首帧后再注入评论，离开原文时丢弃本次任务。
    runAfterFirstPaint(function mountComments() {
        if (!container.isConnected || container.firstElementChild) return

        var script = document.createElement('script')
        script.async = true
        script.src = 'https://giscus.app/client.js'
        // 复用模板给出的仓库、映射和加载方式，避免维护两份属性列表。
        for (var key in container.dataset) {
            if (Object.hasOwn(container.dataset, key)) script.dataset[key] = container.dataset[key]
        }
        container.appendChild(script)
    })
}
