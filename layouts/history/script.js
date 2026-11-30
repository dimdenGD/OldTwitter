let user = {};
let historyIds = [];
let historyIndex = 0;
let end = false;
let linkColors = {};
const HISTORY_CHUNK = 20;

function updateUserData() {
    API.account.verifyCredentials().then(async u => {
        user = u;
        userDataFunction(u);
        renderUserData();
    }).catch(e => {
        if (e === "Not logged in") {
            window.location.href = "/i/flow/login?newtwitter=true";
        }
        console.error(e);
    });
}
// Render
function renderUserData() {
    document.getElementById('user-name').innerText = user.name;
    document.getElementById('user-name').classList.toggle('user-verified', user.verified);
    document.getElementById('user-name').classList.toggle('user-protected', user.protected);

    document.getElementById('user-handle').innerText = `@${user.screen_name}`;
    document.getElementById('user-tweets').innerText = formatLargeNumber(user.statuses_count).replace(/\s/g, ',');
    if(user.statuses_count >= 100000 && vars.showExactValues) {
        let style = document.createElement('style');
        style.innerText = `
            .user-stat-div > h1 { font-size: 18px !important }
            .user-stat-div > h2 { font-size: 13px !important }
        `;
        document.head.appendChild(style);
    }
    document.getElementById('user-following').innerText = formatLargeNumber(user.friends_count).replace(/\s/g, ',');
    document.getElementById('user-followers').innerText = formatLargeNumber(user.followers_count).replace(/\s/g, ',');
    document.getElementById('user-banner').src = user.profile_banner_url ? user.profile_banner_url : 'https://abs.twimg.com/images/themes/theme1/bg.png';
    document.getElementById('user-avatar').src = `${(user.default_profile_image && vars.useOldDefaultProfileImage) ? chrome.runtime.getURL(`images/default_profile_images/default_profile_${Number(user.id_str) % 7}_normal.png`): user.profile_image_url_https}`.replace('_normal.', '_400x400.');
    document.getElementById('wtf-viewall').href = `/i/connect_people?newtwitter=true&user_id=${user.id_str}`;
    document.getElementById('user-avatar-link').href = `/${user.screen_name}`;
    document.getElementById('user-info').href = `/${user.screen_name}`;

    if(vars.enableTwemoji) twemoji.parse(document.getElementById('user-name'));

    if(document.getElementById('user-stats').clientWidth > 300) {
        let style = document.createElement('style');
        style.innerHTML = html`.user-stat-div > h2 { font-size: 10px !important }`;
        document.head.appendChild(style);
    }
}

function showEmpty() {
    document.getElementById('timeline').innerHTML = html`<div style="color:var(--light-gray)">${LOC.empty.message}</div>`;
    document.getElementById('clear-history').hidden = true;
    document.getElementById('loading-box').hidden = true;
    end = true;
}

async function renderHistory() {
    let container = document.getElementById('timeline');
    let ids = historyIds.slice(historyIndex, historyIndex + HISTORY_CHUNK);
    historyIndex += ids.length;
    if(historyIndex >= historyIds.length) end = true;
    if(ids.length === 0) {
        document.getElementById('loading-box').hidden = true;
        return;
    }

    let tweets;
    try {
        tweets = await API.tweet.lookupV2(ids);
    } catch(e) {
        console.error(e);
        container.innerHTML = html`<div style="color:var(--light-gray)">${e}</div>`;
        document.getElementById('loading-box').hidden = true;
        end = true;
        return;
    }

    let rendered = 0;
    for(let id of ids) {
        let tweet = tweets.find(t => t.id_str === id);
        if(!tweet) continue;
        await appendTweet(tweet, container, {
            bigFont: tweet.full_text && tweet.full_text.length < 75
        });
        rendered++;
    }
    if(end && container.children.length === 0) return showEmpty();
    if(rendered === 0 && !end) return renderHistory();
    document.getElementById('loading-box').hidden = true;
}

function loadHistoryIds() {
    return new Promise(resolve => {
        chrome.storage.sync.get(['viewedtweets'], result => {
            resolve(Array.isArray(result.viewedtweets) ? result.viewedtweets : []);
        });
    });
}

let loadingNewTweets = false;

setTimeout(async () => {
    if(!vars) {
        await loadVars();
    }

    // weird bug
    try {
        document.getElementById('wtf-refresh').addEventListener('click', async () => {
            renderDiscovery(false);
        });
    } catch(e) {
        setTimeout(() => location.reload(), 2500);
        console.error(e);
        return;
    }
    document.addEventListener('scroll', async () => {
        // loading new tweets
        if ((window.innerHeight + window.scrollY) >= document.body.scrollHeight - 500 && !end) {
            if (loadingNewTweets) return;
            loadingNewTweets = true;
            await renderHistory();
            setTimeout(() => {
                loadingNewTweets = false;
            }, 250);
        }
    }, { passive: true });
    document.getElementById('clear-history').addEventListener('click', async () => {
        let modal = createModal(html`
            <button class="nice-button">${LOC.delete_all.message}</button>
        `);
        modal.getElementsByClassName('nice-button')[0].addEventListener('click', () => {
            chrome.storage.sync.remove('viewedtweets', () => {
                historyIds = [];
                showEmpty();
                modal.remove();
            });
        });
    });

    // Run
    updateUserData();
    renderDiscovery();
    renderTrends();
    historyIds = await loadHistoryIds();
    if(historyIds.length === 0) showEmpty();
    else renderHistory();
    setInterval(updateUserData, 60000 * 3);
    setInterval(() => renderDiscovery(false), 60000 * 15);
    setInterval(renderTrends, 60000 * 5);
}, 50);
