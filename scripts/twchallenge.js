let solverIframe;
let solveId = 0;
let solveCallbacks = {};
let solveQueue = [];
let solverReady = false;
let solverErrored = false;
let sentData = false;
let solverGeneration = 0;
let initGeneration = -1;
let recoverPromise = null;

async function getBrowser() {
    try {

        const ua = navigator.userAgent || '';
        const uad = navigator.userAgentData;
      
        const generic = new Set(['Chrome', 'Chromium', 'Android WebView', 'Safari', 'Firefox']);
      
        const prettyNames = {
          'Google Chrome': 'Chrome',
          'Microsoft Edge': 'Edge',
          'YaBrowser': 'Yandex Browser',
        };
      
        const rules = [
          ['Facebook', /FBAV\/([\d.]+)/],
          ['Instagram', /Instagram ([\d.]+)/],
          ['Line', /\bLine\/([\d.]+)/],
          ['Electron', /Electron\/([\d.]+)/],
          ['Opera Mini', /Opera Mini\/([\d.]+)/],
          ['Opera', /(?:OPR|OPiOS|OPT)\/([\d.]+)/],
          ['Opera', /Opera\/.+Version\/([\d.]+)/],
          ['Opera', /Opera[\/ ]([\d.]+)/],
          ['Edge', /Edg(?:e|A|iOS)?\/([\d.]+)/],
          ['Samsung Internet', /SamsungBrowser\/([\d.]+)/],
          ['Yandex Browser', /YaBrowser\/([\d.]+)/],
          ['UC Browser', /UCBrowser\/([\d.]+)/],
          ['QQ Browser', /QQBrowser\/([\d.]+)/],
          ['Huawei Browser', /HuaweiBrowser\/([\d.]+)/],
          ['Xiaomi Browser', /MiuiBrowser\/([\d.]+)/],
          ['Whale', /Whale\/([\d.]+)/],
          ['Coc Coc', /coc_coc_browser\/([\d.]+)/],
          ['Silk', /Silk\/([\d.]+)/],
          ['Vivaldi', /Vivaldi\/([\d.]+)/],
          ['Falkon', /Falkon\/([\d.]+)/],
          ['Konqueror', /Konqueror\/([\d.]+)/],
          ['Ladybird', /Ladybird\/([\d.]+)/],
          ['Servo', /Servo\/([\d.]+)/],
          ['NetSurf', /NetSurf\/([\d.]+)/],
          ['Pale Moon', /PaleMoon\/([\d.]+)/],
          ['Basilisk', /Basilisk\/([\d.]+)/],
          ['SeaMonkey', /SeaMonkey\/([\d.]+)/],
          ['K-Meleon', /K-Meleon\/([\d.]+)/],
          ['Waterfox', /Waterfox\/([\d.]+)/],
          ['Floorp', /Floorp\/([\d.]+)/],
          ['Zen', /Zen\/([\d.]+)/],
          ['Firefox', /(?:Firefox|FxiOS)\/([\d.]+)/],
          ['Internet Explorer', /MSIE ([\d.]+)/],
          ['Internet Explorer', /Trident\/.+rv:([\d.]+)/],
          ['Android WebView', /; wv\).+Chrome\/([\d.]+)/],
          ['Chrome', /(?:Chrome|CriOS)\/([\d.]+)/],
          ['Safari', /Version\/([\d.]+).*Safari/],
        ];
      
        let fromUA = null;
        for (const [name, re] of rules) {
          const m = ua.match(re);
          if (m) {
            fromUA = { name, version: m[1] ?? null };
            break;
          }
        }
      
        const pickBrand = (list) => {
          const real = list.filter((b) => !/not.?a.?brand/i.test(b.brand));
          return real.find((b) => b.brand !== 'Chromium') ?? real[0] ?? null;
        };
      
        let name = fromUA?.name ?? 'Unknown';
        let version = fromUA?.version ?? null;
      
        if (uad?.brands?.length) {
          let pick = pickBrand(uad.brands);
          try {
            const hi = await uad.getHighEntropyValues(['fullVersionList']);
            if (hi.fullVersionList?.length) pick = pickBrand(hi.fullVersionList) ?? pick;
          } catch {}
      
          if (pick) {
            const chName = prettyNames[pick.brand] ?? pick.brand;
            if (!(generic.has(chName) && fromUA && !generic.has(fromUA.name))) {
              name = chName;
              version = pick.version;
            }
          }
        }
      
        if (navigator.brave && (name === 'Chrome' || name === 'Chromium')) {
          try {
            if (await navigator.brave.isBrave()) name = 'Brave';
          } catch {}
        }
      
        const major = version ? String(version).split('.')[0] : null;
        return { name, version, major, pretty: major ? `${name} ${major}` : name };
    } catch(e) {
        return { name: navigator.userAgent, version: null, major: null, pretty: navigator.userAgent };
    }
  }

let sandboxUrl = fetch(chrome.runtime.getURL(`sandbox.html`))
    .then((resp) => resp.blob())
    .then((blob) => URL.createObjectURL(blob))
    .catch(console.error);

function requeuePendingSolves() {
    let queued = new Set(solveQueue.map((t) => t.id));
    for (let id of Object.keys(solveCallbacks)) {
        let numId = +id;
        let cb = solveCallbacks[id];
        if (!cb || queued.has(numId)) continue;
        solveQueue.push({ id: numId, path: cb.path, method: cb.method });
        queued.add(numId);
    }
}

let solverMode = "iframe";
let pageSolverPromise = null;

function startPageSolver() {
    if (!pageSolverPromise) {
        pageSolverPromise = chrome.runtime
            .sendMessage({ action: "injectPageSolver" })
            .then((res) => {
                if (!res || !res.ok) throw new Error(res ? res.error : "No response");
            })
            .catch((e) => {
                console.error("Can't start page solver:", e);
                solverErrored = true;
                for (let id in solveCallbacks) {
                    solveCallbacks[id].reject("Solver errored during initialization");
                    delete solveCallbacks[id];
                }
                showInitError(e);
            });
    }
    return pageSolverPromise;
}

async function setPageSolverData(anims, verificationCode) {
    let body;
    while (!(body = document.getElementById("injected-body"))) await sleep(10);
    let holder = document.getElementById("ot-solver-anims");
    if (!holder) {
        holder = document.createElement("div");
        holder.id = "ot-solver-anims";
        holder.style.cssText =
            "position:fixed;left:-9999px;top:0;width:10px;height:10px;overflow:hidden;opacity:0;pointer-events:none";
        body.appendChild(holder);
    }
    holder.innerHTML = anims.join("\n");
    let metas = document.querySelectorAll('meta[name="twitter-site-verification"]');
    if (!metas.length) {
        let meta = document.createElement("meta");
        meta.name = "twitter-site-verification";
        document.head.appendChild(meta);
        metas = [meta];
    }
    for (let meta of metas) meta.content = verificationCode;
}

function solverAvailable() {
    return solverMode === "page" || !!(solverIframe && solverIframe.contentWindow);
}

function solverPost(msg) {
    if (solverMode === "page") {
        window.postMessage(Object.assign({ otSolver: "request" }, msg), location.origin);
    } else {
        solverIframe.contentWindow.postMessage(msg, "*");
    }
}

document.addEventListener("securitypolicyviolation", (e) => {
    if (solverMode !== "iframe" || e.effectiveDirective !== "frame-src" || !e.blockedURI.startsWith("blob")) return;
    solverMode = "page";
    (recoverPromise || Promise.resolve()).then(() => recoverSolver("CSP"));
});

function createSolverFrame() {
    if (solverIframe) solverIframe.remove();
    solverReady = false;
    requeuePendingSolves();
    solverGeneration++;
    if (solverMode === "page") {
        solverIframe = null;
        startPageSolver();
        return;
    }
    let generation = solverGeneration;
    solverIframe = document.createElement("iframe");
    solverIframe.style.position = "fixed";
    solverIframe.style.left = "-9999px";
    solverIframe.style.top = "0";
    solverIframe.width = "10";
    solverIframe.height = "10";
    solverIframe.style.border = "none";
    solverIframe.style.opacity = "0";
    solverIframe.style.pointerEvents = "none";
    solverIframe.tabIndex = -1;
    let resolveLoaded;
    solverIframe._loaded = new Promise((resolve) => {
        resolveLoaded = resolve;
    });
    solverIframe.addEventListener("load", () => {
        if (!solverIframe.src) return;
        resolveLoaded();
    });
    sandboxUrl.then((url) => {
        if (generation !== solverGeneration) return;
        solverIframe.src = url;
    });
    let injectedBody = document.getElementById("injected-body");
    if (injectedBody) {
        injectedBody.appendChild(solverIframe);
    } else {
        let int = setInterval(() => {
            if (generation !== solverGeneration) {
                clearInterval(int);
                return;
            }
            let injectedBody = document.getElementById("injected-body");
            if (injectedBody) {
                injectedBody.appendChild(solverIframe);
                clearInterval(int);
            }
        }, 10);
    }
}

if (!isNewTwitterPage && !isNavigationFrame) createSolverFrame();

function solveChallenge(path, method) {
    return new Promise((resolve, reject) => {
        if (solverErrored) {
            reject("Solver errored during initialization");
            return;
        }
        let id = solveId++;
        let settled = false;
        let timeout = setTimeout(() => {
            if (settled || !solveCallbacks[id]) return;
            settled = true;
            delete solveCallbacks[id];
            solveQueue = solveQueue.filter((t) => t.id !== id);
            reject("Solver timed out");
        }, 30000);
        solveCallbacks[id] = {
            resolve: (v) => {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);
                resolve(v);
            },
            reject: (e) => {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);
                reject(e);
            },
            time: Date.now(),
            path,
            method,
        };
        if (!solverReady || !solverAvailable()) {
            solveQueue.push({ id, path, method });
        } else {
            try {
                solverPost({ action: "solve", id, path, method });
            } catch (e) {
                console.error(`Error sending challenge to solver:`, e);
                delete solveCallbacks[id];
                clearTimeout(timeout);
                settled = true;
                reject(e);
            }
        }
    });
}

function recoverSolver(reason) {
    if (solverErrored) return Promise.resolve();
    if (recoverPromise) return recoverPromise;
    console.warn("Recovering challenge solver:", reason);
    recoverPromise = (async () => {
        try {
            createSolverFrame();
            await initChallenge();
            let start = Date.now();
            while (
                !solverReady &&
                !solverErrored &&
                Date.now() - start < 10000
            ) {
                await new Promise((r) => setTimeout(r, 50));
            }
        } finally {
            recoverPromise = null;
        }
    })();
    return recoverPromise;
}

setInterval(() => {
    if (!sentData || recoverPromise || solverErrored) return;
    let loadingBox = document.getElementById("loading-box");
    let loadingVisible = loadingBox && !loadingBox.hidden;
    if (!solverReady && solveQueue.length) {
        let oldest = Math.min(...solveQueue.map((t) => {
            let cb = solveCallbacks[t.id];
            return cb ? cb.time : Date.now();
        }));
        if (loadingVisible || Date.now() - oldest > 6000) {
            console.log(
                "Something's wrong with the challenge solver, reloading",
                solveQueue
            );
            recoverSolver("watchdog");
        }
    }
}, 2000);

async function showInitError(error) {
    let lastVersion = await extFetch(
        `https://raw.githubusercontent.com/dimdenGD/OldTwitter/master/manifest.json?t=${Date.now()}`
    )
        .then((res) => res.json())
        .then((res) => res.version)
        .catch(() => null);
    let version = chrome.runtime.getManifest().version;
    let outdated = false;
    if (lastVersion) {
        let a = version.split(".").map(Number);
        let b = lastVersion.split(".").map(Number);
        for (let i = 0; i < Math.max(a.length, b.length); i++) {
            if ((a[i] || 0) !== (b[i] || 0)) {
                outdated = (a[i] || 0) < (b[i] || 0);
                break;
            }
        }
    }
    let browser = await getBrowser();
    let reason = !lastVersion
        ? `Most likely: they just broke it again and you may have to wait for an update. Your OldTwitter version is: ${version}`
        : outdated
          ? `Most likely: your OldTwitter is outdated, update it! Your version: ${version}, last version: ${lastVersion}`
          : `Most likely: they just broke it again and you have to wait for an update. You're up to date right now (version ${version})`;
    alert(
        `There was an error in initializing security header generator: \n${error}\n` +
            `Browser: ${browser.name} ${browser.version}\n` +
            `${reason}\n` +
            `Less likely:\n` +
            (location.hostname === "twitter.com" ? `- You're using twitter.com instead of x.com\n` : "") +
            `- Social network tracker protection or some privacy extension is blocking the script\n` +
            `- You're not logged in\n`
    );
}

window.addEventListener("message", async (e) => {
    let data = e.data;
    if (solverMode === "page") {
        if (e.origin !== location.origin || !data || data.otSolver !== "reply") return;
    } else if (!solverIframe || e.source !== solverIframe.contentWindow) {
        return;
    }
    if (data.action === "solved" && typeof data.id === "number") {
        let { id, result } = data;
        if (solveCallbacks[id]) {
            solveCallbacks[id].resolve(result);
            delete solveCallbacks[id];
        }
    } else if (data.action === "error" && typeof data.id === "number") {
        let { id, error } = data;
        if (solveCallbacks[id]) {
            solveCallbacks[id].reject(error);
            delete solveCallbacks[id];
        }
    } else if (data.action === "initError") {
        solverErrored = true;
        for (let id in solveCallbacks) {
            solveCallbacks[id].reject("Solver errored during initialization");
            delete solveCallbacks[id];
        }
        console.error("Error initializing solver:");
        console.error(data.error);
        await showInitError(data.error);
        location.href = `${location.pathname}?newtwitter=true`;
    } else if (data.action === "ready") {
        solverReady = true;
        let queue = solveQueue;
        solveQueue = [];
        for (let task of queue) {
            if (!solveCallbacks[task.id]) continue;
            solverPost({
                action: "solve",
                id: task.id,
                path: task.path,
                method: task.method,
            });
        }
    }
});

let topSolves = {};
if (isNavigationFrame) {
    listenToTop("solved", ({ id, result, error }) => {
        if (!topSolves[id]) return;
        if (error) topSolves[id].reject(error);
        else topSolves[id].resolve(result);
        delete topSolves[id];
    });
}

async function getTransactionId(path, method) {
    if (isNavigationFrame) {
        return new Promise((resolve, reject) => {
            let id = solveId++;
            topSolves[id] = { resolve, reject };
            sendToTop("solve", { id, path, method });
        });
    }
    try {
        return await solveChallenge(path, method);
    } catch (e) {
        if (
            !solverErrored &&
            (String(e).includes("Solver timed out") ||
                String(e).includes("not initialized"))
        ) {
            await recoverSolver(e);
            return await solveChallenge(path, method);
        }
        throw e;
    }
}

window._fetch = window.fetch;
fetch = async function (url, options) {
    if (
        !url.startsWith("/i/api") &&
        !url.startsWith("https://api.twitter.com") &&
        !url.startsWith("https://api.x.com")
    )
        return extFetch(url, options);
    if (!options) options = {};
    if (!options.headers) options.headers = {};
    if (!options.headers["x-twitter-auth-type"]) {
        options.headers["x-twitter-auth-type"] = "OAuth2Session";
    }
    if (!options.headers["x-twitter-active-user"]) {
        options.headers["x-twitter-active-user"] = "yes";
    }
    if (!url.startsWith("http:") && !url.startsWith("https:")) {
        let host = location.hostname;
        if (!["x.com", "twitter.com"].includes(host)) host = "x.com";
        if (!url.startsWith("/")) url = "/" + url;
        url = `https://${host}${url}`;
    }
    let parsedUrl = new URL(url);
    let method = options.method ? options.method.toUpperCase() : "GET";
    let solved = await getTransactionId(parsedUrl.pathname, method);
    options.headers["x-client-transaction-id"] = solved;
    if (
        options.method &&
        options.method.toUpperCase() === "POST" &&
        typeof options.body === "string"
    ) {
        options.headers["Content-Length"] = options.body.length;
    }

    return _fetch(url, options);
};

function findChallengeModuleInHtml(html) {
    let m = html.match(
        /\[((?:"[\w-]+",?)+)\]\.forEach\(function\(\w+\)\{var href="(https:\/\/abs\.twimg\.com\/[^"]+\/)"\+\w+\+"\.js";[^}]*?createElement\(['"]script['"]\)/
    );
    if (!m) return null;
    let names = m[1].match(/[\w-]+/g);
    if (names.length !== 1) return null;
    return `${m[2]}${names[0]}.js`;
}

async function findChallengeModule(entryUrl, imports) {
    let queue = [entryUrl];
    let seen = new Set();
    while (queue.length && seen.size < 30) {
        let url = queue.shift();
        url = imports[url] || url;
        if (seen.has(url)) continue;
        seen.add(url);
        let code = await _fetch(url).then((res) => res.text());
        if (code.includes("x-client-transaction-id")) {
            let m = code.match(
                /import\(["'`](\.{1,2}\/[\w\/-]+\.js)["'`]\)\.then\(\(?(\w+)\)?=>\2\.default\(\)\)/
            );
            if (m) return new URL(m[1], url).href;
        }
        for (let imp of code.matchAll(
            /from\s*["'`](\.{1,2}\/[\w\/-]+\.js)["'`]/g
        )) {
            queue.push(new URL(imp[1], url).href);
        }
    }
    return null;
}

async function initChallenge() {
    let generation = solverGeneration;
    if (initGeneration === generation) return false;
    initGeneration = generation;
    try {
        let homepageData;
        let sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        let host = location.hostname;
        if (!["x.com", "twitter.com"].includes(host)) host = "x.com";
        try {
            homepageData = await _fetch(`https://${host}/`).then((res) =>
                res.text()
            );
        } catch (e) {
            await sleep(500);
            try {
                homepageData = await _fetch(`https://${host}/`).then((res) =>
                    res.text()
                );
            } catch (e) {
                throw new Error("Failed to fetch homepage: " + e);
            }
        }
        if (generation !== solverGeneration) return false;

        let dom = new DOMParser().parseFromString(homepageData, "text/html");
        let verificationKey = dom.querySelector(
            'meta[name="twitter-site-verification"]'
        ).content;
        let anims = Array.from(
            dom.querySelectorAll('svg[id^="loading-x"]')
        ).map((svg) => svg.outerHTML);

        let initData;
        let vendorMatch = homepageData.match(/\/vendor\.(\w+)\.js"/);
        let entryMatch = homepageData.match(
            /https:\/\/abs\.twimg\.com\/[\w\/.-]+\/entry-client-[\w-]+\.js/
        );
        if (vendorMatch) {
            // old webpack client
            let challengePos = homepageData.match(/(\d+):"ondemand.s"/)[1];
            let challengeCode = homepageData.match(
                new RegExp(`${challengePos}:"(\\w+)"`)
            )[1];
            initData = { challengeCode, vendorCode: vendorMatch[1] };
        } else if (entryMatch) {
            // new vite client
            let importMap = dom.querySelector('script[type="importmap"]')?.textContent;
            let imports = (importMap && JSON.parse(importMap).imports) || {};
            let challengeUrl =
                findChallengeModuleInHtml(homepageData) ||
                (await findChallengeModule(entryMatch[0], imports));
            if (!challengeUrl) throw new Error("Challenge module not found");
            initData = { challengeUrl, importMap };
        } else {
            throw new Error("Unknown client");
        }
        if (generation !== solverGeneration) return false;

        OLDTWITTER_CONFIG.verificationKey = verificationKey;

        async function sendInit() {
            if (generation !== solverGeneration) return;
            sentData = true;
            if (solverMode === "page") {
                await setPageSolverData(anims, OLDTWITTER_CONFIG.verificationKey);
                await startPageSolver();
                if (generation !== solverGeneration || solverErrored) return;
                solverPost({ action: "init", nonce: pageScriptNonce, ...initData });
                return;
            }
            if (!solverIframe) return setTimeout(sendInit, 50);
            try {
                await Promise.race([solverIframe._loaded, sleep(5000)]);
            } catch (e) {}
            if (generation !== solverGeneration) return;
            if (!solverIframe || !solverIframe.contentWindow)
                return setTimeout(sendInit, 50);
            solverIframe.contentWindow.postMessage(
                {
                    action: "init",
                    ...initData,
                    anims,
                    verificationCode: OLDTWITTER_CONFIG.verificationKey,
                },
                "*"
            );
        }
        await sendInit();
        return true;
    } catch (e) {
        console.error(`Error during challenge init:`);
        console.error(e);
        await showInitError(e);
        return false;
    }
}

if (!isNewTwitterPage && !isNavigationFrame) initChallenge();
