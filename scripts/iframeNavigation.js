const MAX_NAVIGATION_FRAMES = 6;
const SPARE_FRAME_DELAY = 3000;

let isPageCovered = false;
let missedIntervals = new Map();

window._setInterval = window.setInterval;
window._clearInterval = window.clearInterval;

setInterval = function (callback, ms, ...args) {
    let id = _setInterval(() => {
        if (isPageCovered) missedIntervals.set(id, () => callback(...args));
        else callback(...args);
    }, ms);
    return id;
};
clearInterval = function (id) {
    missedIntervals.delete(id);
    _clearInterval(id);
};

let pageNavigation = null;

function openPreservedPage(href) {
    if (!vars.enableIframeNavigation || (!pageNavigation && !isNavigationFrame)) return false;
    let url = new URL(href, location.href);
    if (url.origin !== location.origin || url.search.includes("newtwitter=true")) return false;
    if (url.pathname.length > 1 && url.pathname.endsWith("/")) url.pathname = url.pathname.slice(0, -1);
    if (url.pathname === "/") url.pathname = "/home";
    if (url.pathname.startsWith("/hashtag/")) {
        url = new URL(`/search?q=%23${url.pathname.slice("/hashtag/".length)}`, url);
    }
    url.pathname = url.pathname.replace(/(\/status\/\d+)\/(photo|video)\/\d+$/, "$1");
    if (!findPage(url.pathname)) return false;
    return pageNavigation ? pageNavigation.open(url.href) : sendToTop("open", { url: url.href });
}

function goToPage(href) {
    if (!openPreservedPage(href)) window.top.location.href = new URL(href, location.href).href;
}

function createNavigation(rootActions, setTabTitle) {
    let nativePush = history.pushState.bind(history);
    let nativeReplace = history.replaceState.bind(history);
    let savedEntry = history.state && history.state.otNavigation;
    let index = savedEntry ? savedEntry.index : 0;
    let revealTimeout;

    function createPage(id, url, first) {
        return { id, url, first, isHome: isHomeUrl(url), frame: null, ready: false, title: "", usedAt: Date.now() };
    }
    function isHomeUrl(href) {
        let url = new URL(href);
        return (url.pathname === "/home" || url.pathname === "/") && !url.search && !url.hash;
    }

    function isSameUrl(a, b) {
        return a === b || (isHomeUrl(a) && isHomeUrl(b));
    }

    let root = createPage(savedEntry ? savedEntry.page : crypto.randomUUID(), location.href, index);
    let pages = [root];
    let active = root;
    let visible = root;
    let spare = null;
    let spareTimeout;

    function createState(state, page) {
        return { ...state, otNavigation: { page: page.id, index } };
    }
    nativeReplace(createState(history.state, root), "", location.href);

    function getFrameSrc(href) {
        if (!pageHeadersKept) return href;
        let url = new URL(href);
        return `${iframeHostPath}?ot_path=${encodeURIComponent(url.pathname + url.search + url.hash)}`;
    }
    function createFrame(src) {
        let frame = document.createElement("iframe");
        frame.className = "iframe-navigation";
        frame.src = src;
        frame.style.cssText = `
            position: fixed;
            top: 0;
            left: 0;
            width: 100vw;
            height: 100vh;
            border: none;
            z-index: 99999;
            visibility: hidden;
            background-color: var(--background-color);
        `;
        frame.addEventListener("otFrameMessage", (e) => {
            if (handleFrameMessage(frame, JSON.parse(e.detail))) e.preventDefault();
        });
        document.body.appendChild(frame);
        return frame;
    }
    function addFrame(page) {
        clearTimeout(spareTimeout);
        let usable = spare && spare.ready;
        if (spare && !usable) spare.frame.remove();
        page.frame = usable ? spare.frame : createFrame(getFrameSrc(page.url));
        pages.push(page);
        if (usable) sendToFrame(page.frame, "use", { url: page.url });
        spare = null;
    }
    function isPageLoading() {
        if (!active.ready || active !== visible) return true;
        let pageDocument = visible.frame ? visible.frame.contentDocument : document;
        let loadingBox = pageDocument && pageDocument.getElementById("loading-box");
        return !!loadingBox && !loadingBox.hidden;
    }
    function createSpare() {
        if (spare || isPageLoading()) return;
        spare = { frame: createFrame(`${iframeHostPath}?ot_spare=1`), ready: false };
    }
    function scheduleSpare(delay) {
        clearTimeout(spareTimeout);
        if (spare) return;
        spareTimeout = setTimeout(() => {
            if (document.hidden || isPageLoading()) return scheduleSpare(1000);
            if (window.requestIdleCallback) requestIdleCallback(createSpare);
            else createSpare();
        }, delay);
    }
    function reloadFrame(page) {
        page.ready = false;
        let frameLocation = page.frame.contentWindow.location;
        if (!pageHeadersKept && frameLocation.href === page.url) frameLocation.reload();
        else frameLocation.replace(getFrameSrc(page.url));
    }
    function removePage(page) {
        pages = pages.filter((p) => p !== page);
        page.frame.remove();
    }
    function hasDraft(page) {
        try {
            return Array.from(page.frame.contentDocument.querySelectorAll("textarea")).some((t) => t.value);
        } catch (e) {
            return false;
        }
    }

    function removeForwardPages() {
        for (let page of pages) {
            if (page.first >= index && page !== root && page !== active && page !== visible) removePage(page);
        }
    }
    function removeOldPages() {
        let frames = pages.filter((p) => p !== root);
        let removable = frames
            .filter((p) => p !== active && p !== visible && !hasDraft(p))
            .sort((a, b) => a.usedAt - b.usedAt);
        removable.slice(0, Math.max(0, frames.length - MAX_NAVIGATION_FRAMES)).forEach(removePage);
    }

    function sendToFrame(frame, type, data) {
        let message = new CustomEvent("otTopMessage", { detail: JSON.stringify({ ...data, type }) });
        frame.contentWindow?.dispatchEvent(message);
    }
    function sendToPage(page, type, data) {
        if (page.frame) sendToFrame(page.frame, type, data);
        else rootActions[type](data);
    }
    function handleFrameMessage(frame, data) {
        if (data.type === "solve") {
            getTransactionId(data.path, data.method).then(
                (result) => sendToFrame(frame, "solved", { id: data.id, result }),
                (e) => sendToFrame(frame, "solved", { id: data.id, error: String(e) })
            );
        } else if (data.type === "spare") {
            if (spare && spare.frame === frame) spare.ready = true;
        } else if (data.type === "open") {
            return open(data.url);
        } else {
            let page = pages.find((p) => p.frame === frame);
            if (page) pageEvents[data.type](page, data);
        }
    }

    function show(page) {
        active = page;
        page.usedAt = Date.now();
        clearTimeout(revealTimeout);
        if (page.ready) reveal(page);
        else revealTimeout = setTimeout(() => reveal(page), 1500);
    }
    function reveal(page) {
        if (page !== active) return;
        clearTimeout(revealTimeout);
        if (page !== visible) {
            let previous = visible;
            visible = page;
            if (page.frame) page.frame.style.visibility = "visible";
            if (previous.frame) previous.frame.style.visibility = "hidden";
            sendToPage(previous, "cover");
            sendToPage(page, "uncover");
        }
        if (page.title) setTabTitle(page.title);
        (page.frame ? page.frame.contentWindow : window).focus();
        removeOldPages();
    }

    window.addEventListener(
        "popstate",
        (e) => {
            let entry = history.state && history.state.otNavigation;
            if (!entry) {
                index++;
                active.url = location.href;
                nativeReplace(createState(history.state, active), "", location.href);
                return;
            }
            index = entry.index;
            let page = pages.find((p) => p.id === entry.page);
            if (!page) {
                page = createPage(entry.page, location.href, index);
                addFrame(page);
            }
            let needsUpdate = page === active || page.url !== location.href;
            page.first = Math.min(page.first, index);
            page.url = location.href;
            if (page !== root || !needsUpdate) e.stopImmediatePropagation();
            show(page);
            if (page === root || !needsUpdate) return;
            if (page.ready) sendToPage(page, "popstate", { url: page.url });
            else reloadFrame(page);
        },
        true
    );

    let pageEvents = {
        register(page, { url, title }) {
            page.title = title;
            page.ready = true;
            if (page.url !== url) pageEvents.replace(page, { state: page === active ? history.state : null, url });
            if (page === active) reveal(page);
            if (page !== visible) sendToPage(page, "cover");
            scheduleSpare(SPARE_FRAME_DELAY);
        },
        push(page, { state, url }) {
            page.url = url;
            if (page !== active) return;
            index++;
            removeForwardPages();
            nativePush(createState(state, page), "", url);
        },
        replace(page, { state, url }) {
            page.url = url;
            if (page === active) nativeReplace(createState(state, page), "", url);
        },
        title(page, { title }) {
            page.title = title;
            if (page === visible) setTabTitle(title);
        },
    };

    function open(url) {
        if (isSameUrl(active.url, url)) {
            if (!active.ready) return true;
            if (active === root) return false;
            reloadFrame(active);
            return true;
        }
        index++;
        removeForwardPages();
        let page = pages.find((p) => isSameUrl(p.url, url)) || (isHomeUrl(url) && pages.find((p) => p.isHome));
        let isNew = !page;
        if (isNew) page = createPage(crypto.randomUUID(), url, index);
        let needsUpdate = !isNew && page.url !== url;
        page.first = Math.min(page.first, index);
        page.url = url;
        nativePush(createState(null, page), "", url);
        if (isNew) addFrame(page);
        show(page);
        if (needsUpdate) {
            if (page.ready) sendToPage(page, "popstate", { url });
            else reloadFrame(page);
        }
        return true;
    }

    return {
        open,
        getRootUrl: () => root.url,
        sendFromRoot: (type, data) => pageEvents[type](root, data),
    };
}

(() => {
    if (!vars.enableIframeNavigation) return;
    let isTop = window === window.top;
    if (!isTop && !isNavigationFrame) return;

    let nativeReplace = history.replaceState.bind(history);
    let titleProperty = Object.getOwnPropertyDescriptor(Document.prototype, "title");
    let currentTitle = titleProperty.get.call(document);
    function setTabTitle(title) {
        titleProperty.set.call(document, title);
    }

    let previousOverflow = "";
    let pausedVideos = [];
    let actions = {
        cover() {
            if (isPageCovered) return;
            isPageCovered = true;
            if (isTop) {
                previousOverflow = document.body.style.overflowY;
                document.body.style.overflowY = "hidden";
            }
            pausedVideos = Array.from(document.querySelectorAll("video")).filter(
                (v) => !v.paused && v !== document.pictureInPictureElement
            );
            pausedVideos.forEach((v) => v.pause());
        },
        uncover() {
            if (!isPageCovered) return;
            isPageCovered = false;
            if (isTop) document.body.style.overflowY = previousOverflow;
            pausedVideos.filter((v) => v.muted).forEach((v) => v.play().catch(() => {}));
            let missed = Array.from(missedIntervals.values());
            missedIntervals.clear();
            for (let callback of missed) {
                try {
                    callback();
                } catch (e) {
                    console.error(e);
                }
            }
        },
        popstate({ url }) {
            if (isTop) return window.dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
            nativeReplace(null, "", url);
            window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
        },
    };

    let send = sendToTop;
    if (isTop) {
        pageNavigation = createNavigation(actions, setTabTitle);
        send = pageNavigation.sendFromRoot;
    } else {
        for (let type in actions) listenToTop(type, actions[type]);
    }

    function changeUrl(type, state, url) {
        let currentUrl = isTop ? pageNavigation.getRootUrl() : location.href;
        let newUrl = url === undefined || url === null ? currentUrl : new URL(url, currentUrl).href;
        if (!isTop) nativeReplace(null, "", newUrl);
        send(type, { state, url: newUrl });
    }
    history.pushState = (state, title, url) => changeUrl("push", state, url);
    history.replaceState = (state, title, url) => changeUrl("replace", state, url);
    Object.defineProperty(document, "title", {
        configurable: true,
        get: () => currentTitle,
        set: (title) => {
            currentTitle = title;
            if (!isTop) setTabTitle(title);
            send("title", { title });
        },
    });
    send("register", { url: location.href, title: currentTitle });

    window.addEventListener("click", (e) => {
        if (e.defaultPrevented || e.button !== 0) return;
        if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
        let a = e.target.closest && e.target.closest("a[href]");
        if (!a || !/^https?:/.test(a.href) || a.getAttribute("href").startsWith("#")) return;
        if ((a.target && a.target !== "_self") || a.hasAttribute("download")) return;
        if (openPreservedPage(a.href)) {
            e.preventDefault();
        } else if (!isTop) {
            e.preventDefault();
            window.top.location.href = a.href;
        }
    });
})();
