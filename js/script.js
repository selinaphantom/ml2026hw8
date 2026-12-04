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
    
    let currentPage = 1;
    const PAGE_SIZE = 100;
    
    const svgTextCache = new Map();
    
    // 建立分頁區域，放在字體展示區下方
    const paginationNav = document.createElement("nav");
    paginationNav.className = "pagination";
    paginationNav.setAttribute("aria-label", "字體分頁");
    gallery.insertAdjacentElement("afterend", paginationNav);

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
        selectionCount.textContent = `每頁顯示 100 個字，每行 10 個字`;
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

    // 將 SVG 暫時放入畫面外的測量區，讓瀏覽器計算真實筆畫範圍。
    // 不假設 SVG 一定是 300x300、900x900，也不要求使用者知道元素種類。
    const SVG_NS = "http://www.w3.org/2000/svg";
    const NORMALIZED_SIZE = 300;
    const NORMALIZED_PADDING = 30;

    function readViewBox(svg) {
        const values = (svg.getAttribute("viewBox") || "").trim().split(/[ ,]+/).map(Number);
        if (values.length === 4 && values.every(Number.isFinite) && values[2] > 0 && values[3] > 0) {
            return values;
        }
        const width = parseFloat(svg.getAttribute("width")) || 300;
        const height = parseFloat(svg.getAttribute("height")) || 300;
        return [0, 0, width, height];
    }

    function mountForMeasurement(svg) {
        const [, , vbWidth, vbHeight] = readViewBox(svg);
        svg.setAttribute("width", String(Math.max(300, vbWidth)));
        svg.setAttribute("height", String(Math.max(300, vbHeight)));
        svg.style.position = "fixed";
        svg.style.left = "-10000px";
        svg.style.top = "0";
        svg.style.width = `${Math.max(300, vbWidth)}px`;
        svg.style.height = `${Math.max(300, vbHeight)}px`;
        svg.style.visibility = "hidden";
        svg.style.pointerEvents = "none";
        document.body.append(svg);
    }

    function unmountAfterMeasurement(svg) {
        svg.remove();
        svg.style.removeProperty("position");
        svg.style.removeProperty("left");
        svg.style.removeProperty("top");
        svg.style.removeProperty("width");
        svg.style.removeProperty("height");
        svg.style.removeProperty("visibility");
        svg.style.removeProperty("pointer-events");
    }

    function normalizeSvgForDisplay(svg) {
        mountForMeasurement(svg);
        try {
            const box = svg.getBBox();
            if (box && box.width > 0 && box.height > 0) {
                const padX = Math.max(box.width * 0.06, 2);
                const padY = Math.max(box.height * 0.06, 2);
                svg.setAttribute("viewBox", [
                    box.x - padX, box.y - padY,
                    box.width + padX * 2, box.height + padY * 2
                ].join(" "));
            }
            svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
            svg.removeAttribute("width");
            svg.removeAttribute("height");
            svg.classList.add("phrase-glyph");
            return svg;
        } finally {
            unmountAfterMeasurement(svg);
        }
    }

    // 將常見 SVG 幾何元素轉成 path，讓 path、line、polyline、polygon、rect、circle、ellipse
    // 都能進入同一套 MorphSVG 正規化流程。保留原本的 class、style、transform 等屬性。
    function convertBasicShapeToPath(element) {
        const tag = element.tagName.toLowerCase();
        const n = name => parseFloat(element.getAttribute(name)) || 0;
        let d = "";
        if (tag === "line") {
            d = `M ${n("x1")} ${n("y1")} L ${n("x2")} ${n("y2")}`;
        } else if (tag === "polyline" || tag === "polygon") {
            const points = (element.getAttribute("points") || "").trim().split(/[ ,]+/).map(Number);
            if (points.length < 4 || points.length % 2) return null;
            d = points.reduce((acc, value, index) => acc + (index % 2 === 0 ? `${index === 0 ? "M" : " L"} ${value}` : ` ${value}`), "");
            if (tag === "polygon") d += " Z";
        } else if (tag === "rect") {
            const x=n("x"), y=n("y"), w=n("width"), h=n("height");
            if (!(w > 0 && h > 0)) return null;
            let rx=Math.max(0, n("rx")), ry=Math.max(0, n("ry"));
            if (!rx && ry) rx=ry;
            if (!ry && rx) ry=rx;
            rx=Math.min(rx,w/2); ry=Math.min(ry,h/2);
            d = rx && ry
                ? `M ${x+rx} ${y} H ${x+w-rx} A ${rx} ${ry} 0 0 1 ${x+w} ${y+ry} V ${y+h-ry} A ${rx} ${ry} 0 0 1 ${x+w-rx} ${y+h} H ${x+rx} A ${rx} ${ry} 0 0 1 ${x} ${y+h-ry} V ${y+ry} A ${rx} ${ry} 0 0 1 ${x+rx} ${y} Z`
                : `M ${x} ${y} H ${x+w} V ${y+h} H ${x} Z`;
        } else if (tag === "circle" || tag === "ellipse") {
            const cx=n("cx"), cy=n("cy");
            const rx=tag === "circle" ? n("r") : n("rx");
            const ry=tag === "circle" ? rx : n("ry");
            if (!(rx > 0 && ry > 0)) return null;
            d = `M ${cx-rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx+rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx-rx} ${cy} Z`;
        } else {
            return null;
        }
        const path = document.createElementNS(SVG_NS, "path");
        for (const attr of [...element.attributes]) {
            if (!["x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "width", "height", "points"].includes(attr.name)) {
                path.setAttribute(attr.name, attr.value);
            }
        }
        path.setAttribute("d", d);
        element.replaceWith(path);
        return path;
    }

    function getMorphablePaths(svg) {
        const unsupported = [...svg.querySelectorAll("text, use, image, foreignObject")];
        if (unsupported.length) {
            throw new Error("SVG 含有文字、use、image 或 foreignObject 元素；請先將這些元素轉成路徑（Path）再使用變形動畫。");
        }
        const shapes = [...svg.querySelectorAll("line, polyline, polygon, rect, circle, ellipse")]
            .filter(shape => !shape.closest("defs, clipPath, mask, marker, pattern, symbol"));
        for (const shape of shapes) {
            if (!convertBasicShapeToPath(shape)) {
                throw new Error(`無法轉換 SVG 元素：${shape.tagName}`);
            }
        }
        return [...svg.querySelectorAll("path")]
            .filter(path => !path.closest("defs, clipPath, mask, marker, pattern, symbol"));
    }

    const STYLE_PROPERTIES = [
        "fill", "fill-rule", "fill-opacity", "stroke", "stroke-width", "stroke-linecap",
        "stroke-linejoin", "stroke-miterlimit", "stroke-dasharray", "stroke-dashoffset",
        "stroke-opacity", "opacity", "clip-rule", "vector-effect", "paint-order"
    ];

    function normalizeSvgForMorph(svg,enlarge = 1) {
        mountForMeasurement(svg);
        try {
            const paths = getMorphablePaths(svg);
            if (!paths.length) throw new Error("SVG 中找不到可變形的圖形路徑。");
            const rootScreenMatrix = svg.getScreenCTM();
            if (!rootScreenMatrix) throw new Error("瀏覽器無法計算 SVG 座標，請確認 SVG 有有效的 viewBox。");
            const rootInverse = rootScreenMatrix.inverse();
            const pathRecords = paths.map(path => {
                const length = path.getTotalLength();
                if (!Number.isFinite(length) || length <= 0) return null;
                const pathMatrix = rootInverse.multiply(path.getScreenCTM());
                const sampleCount = Math.max(48, Math.min(420, Math.ceil(length / 2.5)));
                const points = [];
                for (let i = 0; i <= sampleCount; i++) {
                    const point = path.getPointAtLength(length * i / sampleCount);
                    const mapped = new DOMPoint(point.x, point.y).matrixTransform(pathMatrix);
                    points.push({ x: mapped.x, y: mapped.y });
                }
                const computed = getComputedStyle(path);
                const styles = {};
                for (const property of STYLE_PROPERTIES) {
                    const value = computed.getPropertyValue(property);
                    if (value) styles[property] = value;
                }
                return { path, points, styles, closed: /[zZ]\s*$/.test(path.getAttribute("d") || "") };
            }).filter(Boolean);

            if (!pathRecords.length) throw new Error("SVG 路徑沒有可計算的筆畫長度。");

            const allPoints = pathRecords.flatMap(record => record.points);
            
            const minX = Math.min(...allPoints.map(point => point.x));
            const maxX = Math.max(...allPoints.map(point => point.x));
            const minY = Math.min(...allPoints.map(point => point.y));
            const maxY = Math.max(...allPoints.map(point => point.y));
            
            const boxWidth = Math.max(maxX - minX, 0.001);
            const boxHeight = Math.max(maxY - minY, 0.001);
            
            const availableSize = NORMALIZED_SIZE - NORMALIZED_PADDING * 2;
            
            const scale = availableSize / Math.max(boxWidth, boxHeight);
            
            const finalScale = scale * enlarge;

            function getMedian(values) {
                const sorted = [...values].sort((a, b) => a - b);
                const middle = Math.floor(sorted.length / 2);
            
                return sorted.length % 2 === 0
                    ? (sorted[middle - 1] + sorted[middle]) / 2
                    : sorted[middle];
            }
            
            const centerX = getMedian(allPoints.map(point => point.x));
            const centerY = getMedian(allPoints.map(point => point.y));
            
            const offsetX = NORMALIZED_SIZE / 2 - centerX * finalScale;
            const offsetY = NORMALIZED_SIZE / 2 - centerY * finalScale;

            const normalizedSvg = document.createElementNS(SVG_NS, "svg");
            normalizedSvg.setAttribute("viewBox", `0 0 ${NORMALIZED_SIZE} ${NORMALIZED_SIZE}`);
            normalizedSvg.setAttribute("preserveAspectRatio", "xMidYMid meet");
            normalizedSvg.setAttribute("xmlns", SVG_NS);
            normalizedSvg.classList.add("glyph-svg");

            function scaleStrokeMetric(value) {
                if (!value || value === "none" || value.includes("%")) return value;
                return value.replace(/-?\d*\.?\d+(?:e[-+]?\d+)?/ig, number => String(Number(number) * finalScale));
            }

            for (const record of pathRecords) {
                const points = record.points.map(point => ({
                    x: point.x * finalScale + offsetX,
                    y: point.y * finalScale + offsetY
                }));
                // 對不連續的子路徑重新起筆，避免把不同筆畫錯誤連成一條線。
                const commands = [];
                let previous = null;
                const gapThreshold = Math.max(9, Math.hypot(boxWidth, boxHeight) / 45 * scale);
                for (const point of points) {
                    const separated = previous && Math.hypot(point.x - previous.x, point.y - previous.y) > gapThreshold;
                    commands.push(`${!previous || separated ? "M" : "L"} ${point.x.toFixed(3)} ${point.y.toFixed(3)}`);
                    previous = point;
                }
                if (record.closed && points.length > 2) commands.push("Z");
                const normalizedPath = document.createElementNS(SVG_NS, "path");
                normalizedPath.setAttribute("d", commands.join(" "));
                for (const [property, value] of Object.entries(record.styles)) {
                    const adjusted = ["stroke-width", "stroke-dasharray", "stroke-dashoffset"].includes(property)
                        ? scaleStrokeMetric(value)
                        : value;
                    normalizedPath.setAttribute(property, adjusted);
                }
                normalizedSvg.append(normalizedPath);
            }
            return normalizedSvg;
        } finally {
            unmountAfterMeasurement(svg);
        }
    }

    // 原始句子優先採用 font_dataset 中的潦草 SVG；該字不存在才退回原始網頁字型。
async function renderOriginalShowcase() {

    // 等待自訂字體載入完成
    if (document.fonts) {
        await document.fonts.load(
            '48pt "Merge"'
        );
    }

    const phraseLines = document.querySelectorAll(".phrase-line");

    phraseLines.forEach(line => {

        const phrase = line.dataset.phrase || line.textContent;

        // 保留原始文字，交由 CSS 字體 fallback 處理缺字
        line.textContent = phrase;

    });
}

    function createCard(pair, sourceSvg, targetSvg) {
        const sourcePaths = [...sourceSvg.querySelectorAll("path")];
        const targetPaths = [...targetSvg.querySelectorAll("path")];
        if (!sourcePaths.length || sourcePaths.length !== targetPaths.length) {
            throw new Error(`${pair.category}/${pair.label}.svg 正規化後的工整與潦草筆畫數量不一致（${sourcePaths.length} / ${targetPaths.length}），目前無法逐筆畫變形。`);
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
    
    function renderPagination(totalPages) {
        paginationNav.replaceChildren();
    
        function addPageButton(label, page, disabled = false, active = false) {
            const button = document.createElement("button");
    
            button.type = "button";
            button.className = "page-button";
            button.textContent = label;
            button.disabled = disabled;
    
            if (active) {
                button.classList.add("active");
                button.setAttribute("aria-current", "page");
            }
    
            button.addEventListener("click", () => {
                loadSelectedCategory(page);
            });
    
            paginationNav.append(button);
        }
    
        // 第一頁
        addPageButton("<<", 1, currentPage === 1);
    
        // 上一頁
        addPageButton("<", currentPage - 1, currentPage === 1);
    
        // 所有頁碼
        for (let page = 1; page <= totalPages; page++) {
            addPageButton(
                String(page),
                page,
                false,
                page === currentPage
            );
        }
    
        // 下一頁
        addPageButton(">", currentPage + 1, currentPage === totalPages);
    
        // 最後一頁
        addPageButton(">>", totalPages, currentPage === totalPages);
    }

    
    async function loadSelectedCategory(page = currentPage) {
        if (isLoading) return;
    
        const category = categorySelect.value;
        if (!category) return;
    
        // 取得目前種類的所有配對字體
        const allPairs = pairedByCategory.get(category) || [];
    
        // 根據總字數計算頁數
        const totalPages = Math.ceil(allPairs.length / PAGE_SIZE);
    
        if (totalPages === 0) {
            setStatus("找不到可顯示的字體。");
            paginationNav.replaceChildren();
            return;
        }
    
        // 確保頁數在有效範圍內
        currentPage = Math.max(1, Math.min(page, totalPages));
    
        // 計算目前頁面應顯示的字體
        const startIndex = (currentPage - 1) * PAGE_SIZE;
        const selected = allPairs.slice(
            startIndex,
            startIndex + PAGE_SIZE
        );
    
        isLoading = true;
        reloadButton.disabled = true;
        categorySelect.disabled = true;
    
        // 停止上一頁的動畫
        currentAnimations.forEach(animation => animation.kill());
        currentAnimations = [];
    
        // 清空上一頁的字體
        gallery.replaceChildren();
    
        // 載入期間暫時停用分頁按鈕
        paginationNav.querySelectorAll("button").forEach(button => {
            button.disabled = true;
        });
    
        try {
            if (typeof MorphSVGPlugin === "undefined") {
                throw new Error(
                    "MorphSVGPlugin 載入失敗。請確認網路連線及 index.html 中的外掛網址。"
                );
            }
    
            await renderOriginalShowcase(category);
    
            setStatus(
                `正在載入「${category}」第 ${currentPage} / ${totalPages} 頁，共 ${selected.length} 個字…`
            );
    
            const failed = [];
    
            for (let i = 0; i < selected.length; i += 20) {
                const batch = selected.slice(i, i + 20);
    
                const results = await Promise.allSettled(
                    batch.map(async pair => {
                        const [rawSourceSvg, rawTargetSvg] = await Promise.all([
                            loadSvg(pair.source),
                            loadSvg(pair.target)
                        ]);
    
                        // 工整字維持 1 倍，潦草字放大 3 倍
                        const sourceSvg = normalizeSvgForMorph(rawSourceSvg, 1);
                        const targetSvg = normalizeSvgForMorph(rawTargetSvg, 1.5);
    
                        createCard(pair, sourceSvg, targetSvg);
                    })
                );
    
                failed.push(
                    ...results.filter(result => result.status === "rejected")
                );
            }
    
            const successCount = selected.length - failed.length;
    
            setStatus(
                `完成：「${category}」第 ${currentPage} / ${totalPages} 頁，成功顯示 ${successCount} / ${selected.length} 個字`,
                failed.length
                    ? `${failed.length} 個字載入失敗，詳細原因請查看瀏覽器 Console。`
                    : `目前種類有 ${allPairs.length} 個配對字體，共 ${totalPages} 頁。`
            );
    
            failed.forEach(result => console.error(result.reason));
    
        } catch (error) {
            console.error(error);
            setStatus("載入失敗", error.message);
    
        } finally {
            isLoading = false;
            reloadButton.disabled = false;
            categorySelect.disabled = false;
    
            // 更新頁碼與目前頁面狀態
            renderPagination(totalPages);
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
    
    categorySelect.addEventListener("change", () => {
        currentPage = 1;
        loadSelectedCategory(1);
    });
    
    reloadButton.addEventListener("click", () => {
        loadSelectedCategory(currentPage);
    });
    
    initialize();
})();
