(() => {
    "use strict";

    const config = window.FONT_DATA_CONFIG;
    const gallery = document.getElementById("gallery");
    const statusText = document.getElementById("statusText");
    const statusDetail = document.getElementById("statusDetail");
    const reloadButton = document.getElementById("reloadButton");
    const categorySelect = document.getElementById("categorySelect");
    const selectionCount = document.getElementById("selectionCount");

    let currentAnimations = [];
    let pairedByCategory = new Map();
    let roughGlyphsByLabel = new Map();
    let isLoading = false;
    const svgTextCache = new Map();

    function setStatus(message, detail = "") {
        statusText.textContent = message;
        statusDetail.textContent = detail;
    }

    function getRepositoryInfo() {
        let owner = config.owner;
        let repo = config.repo;
        if ((!owner || !repo) && location.hostname.endsWith(".github.io")) {
            owner ||= location.hostname.replace(/\.github\.io$/i, "");
            const firstPath = location.pathname.split("/").filter(Boolean)[0];
            repo ||= firstPath || `${owner}.github.io`;
        }
        if (!owner || !repo) {
            throw new Error("無法自動判斷 GitHub Repository。請確認網站已部署到 GitHub Pages；若在本機預覽，請在 config.js 填入 owner 與 repo。");
        }
        return { owner, repo };
    }

    function shuffle(items) {
        const result = [...items];
        for (let i = result.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [result[i], result[j]] = [result[j], result[i]];
        }
        return result;
    }

    function githubRawUrl(path) {
        const { owner, repo } = getRepositoryInfo();
        const encodedPath = path.split("/").map(encodeURIComponent).join("/");
        return `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(config.branch)}/${encodedPath}`;
    }

    async function getRepositoryFiles() {
        const { owner, repo } = getRepositoryInfo();
        const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(config.branch)}?recursive=1`;
        const response = await fetch(apiUrl, {
            headers: { "Accept": "application/vnd.github+json" },
            cache: "no-store"
        });
        if (!response.ok) {
            if (response.status === 404) throw new Error("找不到 Repository 或 branch。請確認 font_dataset 與網站位於同一個公開 Repository，且 branch 設定正確。");
            if (response.status === 403) throw new Error("GitHub API 暫時無法存取，可能已達未登入 API 請求限制，請稍後再試。");
            throw new Error(`GitHub API 回應錯誤：HTTP ${response.status}`);
        }
        const data = await response.json();
        if (data.truncated) throw new Error("GitHub 回傳的檔案清單遭到截斷，無法完整搜尋資料集。");
        return (data.tree || [])
            .filter(item => item.type === "blob" && item.path.toLowerCase().endsWith(".svg"))
            .map(item => item.path);
    }

    function buildPairs(paths) {
        const rootParts = config.datasetPath.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
        const byCategory = new Map();
        for (const path of paths) {
            const parts = path.split("/");
            if (parts.length !== rootParts.length + 3) continue;
            if (!rootParts.every((part, index) => parts[index] === part)) continue;
            const [category, style, filename] = parts.slice(rootParts.length);
            if (style !== config.neatFolder && style !== config.roughFolder) continue;
            if (!byCategory.has(category)) byCategory.set(category, { neat: new Map(), rough: new Map() });
            const files = byCategory.get(category);
            (style === config.neatFolder ? files.neat : files.rough).set(filename, path);
        }

        const result = new Map();
        roughGlyphsByLabel = new Map();
        for (const [category, files] of byCategory) {
            const pairs = [];

            // 展示原始句子只需要潦草 SVG，因此即使沒有對應工整字，也先收錄潦草字。
            for (const [filename, roughPath] of files.rough) {
                const label = filename.replace(/\.svg$/i, "");
                if (!roughGlyphsByLabel.has(label)) roughGlyphsByLabel.set(label, []);
                roughGlyphsByLabel.get(label).push({ category, path: roughPath });
            }

            // 下方 56 個字的 Morph 動畫則必須同時有工整與潦草版本。
            for (const [filename, source] of files.neat) {
                const target = files.rough.get(filename);
                if (!target) continue;
                const label = filename.replace(/\.svg$/i, "");
                pairs.push({ label, category, source, target });
            }
            if (pairs.length) result.set(category, pairs);
        }
        return result;
    }

    function populateCategorySelect() {
        const categories = [...pairedByCategory.keys()].sort((a, b) => a.localeCompare(b, "zh-Hant"));
        categorySelect.replaceChildren();
        if (!categories.length) {
            categorySelect.add(new Option("找不到有效的字體種類", ""));
            categorySelect.disabled = true;
            throw new Error("在 font_dataset 中找不到有效的工整／潦草 SVG 配對。請確認資料夾架構及檔名相同。");
        }
        for (const category of categories) {
            const count = pairedByCategory.get(category).length;
            categorySelect.add(new Option(`${category}（${count} 組配對）`, category));
        }
        categorySelect.disabled = false;
        selectionCount.textContent = `每種類隨機 ${config.itemsPerCategory} 個字｜每行 ${config.columns} 個`;
    }

    function selectRandomPairs(category) {
        const pairs = pairedByCategory.get(category) || [];
        const count = Number(config.itemsPerCategory) || 56;
        if (pairs.length < count) {
            throw new Error(`「${category}」目前只有 ${pairs.length} 組有效配對，少於需要的 ${count} 組。請補足相同檔名的工整與潦草 SVG。`);
        }
        return shuffle(pairs).slice(0, count);
    }

    async function getSvgText(path) {
        if (!svgTextCache.has(path)) {
            const request = fetch(githubRawUrl(path), { cache: "force-cache" }).then(response => {
                if (!response.ok) throw new Error(`無法讀取 SVG：${path}（HTTP ${response.status}）`);
                return response.text();
            });
            svgTextCache.set(path, request);
        }
        return svgTextCache.get(path);
    }

    async function loadSvg(path) {
        const text = await getSvgText(path);
        const doc = new DOMParser().parseFromString(text, "image/svg+xml");
        if (doc.querySelector("parsererror") || doc.documentElement.tagName.toLowerCase() !== "svg") {
            throw new Error(`SVG 格式錯誤：${path}`);
        }
        return document.importNode(doc.documentElement, true);
    }

    // 原始句子優先採用 font_dataset 中的潦草 SVG；該字不存在才退回原始網頁字型。
    async function renderOriginalShowcase(preferredCategory = "") {
        const phraseLines = document.querySelectorAll(".phrase-line");
        for (const line of phraseLines) {
            const phrase = line.dataset.phrase || line.textContent;
            const fragment = document.createDocumentFragment();
            for (const character of phrase) {
                const candidates = roughGlyphsByLabel.get(character) || [];
                const preferred = candidates.find(item => item.category === preferredCategory);
                const chosen = preferred || candidates[0];
                if (chosen) {
                    try {
                        const svg = await loadSvg(chosen.path);
                        svg.removeAttribute("width");
                        svg.removeAttribute("height");
                        svg.classList.add("phrase-glyph");
                        svg.setAttribute("aria-hidden", "true");
                        fragment.append(svg);
                        continue;
                    } catch (error) {
                        console.warn(`展示文字「${character}」的潦草 SVG 載入失敗，改用原始字型。`, error);
                    }
                }
                const fallback = document.createElement("span");
                fallback.className = "phrase-fallback";
                fallback.textContent = character;
                fragment.append(fallback);
            }
            line.replaceChildren(fragment);
        }
    }

    function createCard(pair, sourceSvg, targetSvg) {
        const sourcePaths = [...sourceSvg.querySelectorAll("path")];
        const targetPaths = [...targetSvg.querySelectorAll("path")];
        if (!sourcePaths.length || sourcePaths.length !== targetPaths.length) {
            throw new Error(`${pair.category}/${pair.label}.svg 的工整與潦草 SVG path 數量不一致（${sourcePaths.length} / ${targetPaths.length}），無法直接變形。`);
        }
        const card = document.createElement("figure");
        card.className = "svg-card";
        const caption = document.createElement("figcaption");
        caption.textContent = pair.label;
        sourceSvg.setAttribute("role", "img");
        sourceSvg.setAttribute("aria-label", `${pair.label}字體變形動畫`);
        sourceSvg.classList.add("glyph-svg");
        card.append(caption, sourceSvg);
        gallery.append(card);

        const animations = sourcePaths.map((sourcePath, index) => gsap.to(sourcePath, {
            morphSVG: targetPaths[index],
            duration: 2,
            ease: "expo.inOut",
            repeat: -1,
            yoyo: true
        }));
        currentAnimations.push(...animations);
    }

    async function loadSelectedCategory() {
        if (isLoading) return;
        const category = categorySelect.value;
        if (!category) return;
        isLoading = true;
        reloadButton.disabled = true;
        categorySelect.disabled = true;
        currentAnimations.forEach(animation => animation.kill());
        currentAnimations = [];
        gallery.replaceChildren();

        try {
            if (typeof MorphSVGPlugin === "undefined") throw new Error("MorphSVGPlugin 載入失敗。請確認網路連線及 index.html 中的外掛網址。");
            await renderOriginalShowcase(category);
            const selected = selectRandomPairs(category);
            setStatus(`正在載入「${category}」的隨機 ${selected.length} 個字…`);
            const failed = [];
            for (let i = 0; i < selected.length; i += 8) {
                const batch = selected.slice(i, i + 8);
                const results = await Promise.allSettled(batch.map(async pair => {
                    const [sourceSvg, targetSvg] = await Promise.all([loadSvg(pair.source), loadSvg(pair.target)]);
                    createCard(pair, sourceSvg, targetSvg);
                }));
                failed.push(...results.filter(result => result.status === "rejected"));
            }
            const successCount = selected.length - failed.length;
            setStatus(
                `完成：${category} 成功顯示 ${successCount} / ${selected.length} 個字`,
                failed.length ? `${failed.length} 個字載入失敗，詳細原因請查看瀏覽器 Console。` : "上方原始句子優先使用資料集中的潦草字；下方每個字持續在工整與潦草 SVG 之間變形。"
            );
            failed.forEach(result => console.error(result.reason));
        } catch (error) {
            console.error(error);
            setStatus("載入失敗", error.message);
        } finally {
            isLoading = false;
            reloadButton.disabled = false;
            categorySelect.disabled = false;
        }
    }

    async function initialize() {
        reloadButton.disabled = true;
        categorySelect.disabled = true;
        try {
            if (!config) throw new Error("找不到 config.js，請確認它位於 index.html 同一層目錄。");
            setStatus("正在搜尋同一個 GitHub Repository 的 font_dataset…");
            const paths = await getRepositoryFiles();
            pairedByCategory = buildPairs(paths);
            populateCategorySelect();
            setStatus(`找到 ${pairedByCategory.size} 種字體種類，正在載入展示內容…`);
            await loadSelectedCategory();
        } catch (error) {
            console.error(error);
            setStatus("載入失敗", error.message);
            reloadButton.disabled = false;
        }
    }

    categorySelect.addEventListener("change", loadSelectedCategory);
    reloadButton.addEventListener("click", loadSelectedCategory);
    initialize();
})();
