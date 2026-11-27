/**
 * 投開票所選務實境教學系統 - 3D 互動導覽介面、即時 HUD 與唱計票語音播報邏輯
 */

document.addEventListener("DOMContentLoaded", () => {
    let currentMode = "polling";
    let currentStationIndex = 0;
    let autoTourTimer = null;
    let voiceEnabled = true;

    // 紀錄各模式已瀏覽站點，提供學習探索進度追蹤
    const visitedStations = {
        polling: new Set([HANDBOOK_DATA.pollingStations[0].id]),
        counting: new Set()
    };

    // 候選人看板設定
    const TALLY_CANDIDATES = [
        { label: "1號 快樂鯉魚", color: "#38bdf8" },
        { label: "2號 秋老虎", color: "#f59e0b" },
        { label: "3號 公民神", color: "#10b981" },
        { label: "無效票認定", color: "#f43f5e" }
    ];

    // 投票動線模擬 8 階段即時教學提示（含圈票處低頭蓋下「ト」字圈選章特寫）
    const VOTER_SIM_STAGES = [
        "【階段 1 / 8】由單向入口處緩步進入，提醒關閉手機電源或暫放手機籃",
        "【階段 2 / 8】停步查驗身分證：核對國民身分證容貌、法定年齡與服飾規範",
        "【階段 3 / 8】領票處查對選舉人名冊，簽名或蓋章（按指印須雙人證明）領取選票",
        "【階段 4 / 8】於圈票處前方 2m ~ 2.5m 等候線排隊等候，維護投票秘密",
        "【階段 5 / 8】掀開秘密圈票遮簾，步入圈票處遮屏站定",
        "【階段 6 / 8】低頭拿起中選會圈選工具沾紅印泥，穩穩蓋下「ト」字圈選章！",
        "【階段 7 / 8】將圈選後之選票摺疊（嚴禁亮票），投入對應顏色投票匭",
        "【階段 8 / 8】完成神聖投票，依單向動線由出口處離場"
    ];

    // 取得當前模式的導覽站點陣列
    function getActiveStations() {
        return currentMode === "polling"
            ? HANDBOOK_DATA.pollingStations
            : HANDBOOK_DATA.countingStations;
    }

    // 將職務細目開頭的【標籤】美化成高辨識度膠囊樣式
    function formatDutyText(text) {
        return text.replace(/^【([^】]+)】/, '<span class="duty-tag">$1</span>');
    }

    // =========================================================================
    // 唱票(男聲)與記票(女聲) Web Speech API 100% 必出聲雙聲道語音系統
    // =========================================================================
    let cachedMaleVoice = null;
    let cachedFemaleVoice = null;
    let hasDistinctGenderVoices = false;
    const activeUtterances = []; // 保留參考避免瀏覽器 GC 導致唸到一半斷音
    let pendingSpeakTimer = null;

    function resolveGenderVoices() {
        if (!("speechSynthesis" in window)) return;
        const voices = window.speechSynthesis.getVoices();
        if (!voices || voices.length === 0) return;

        // 僅優先選用本機離線可靠之 zh-TW 語音（避免雲端語音在部分環境靜默無聲）
        const localTw = voices.filter(v => (v.lang === "zh-TW" || v.lang === "zh_TW") && v.localService);
        const allTw = voices.filter(v => v.lang === "zh-TW" || v.lang === "zh_TW");
        const localZh = voices.filter(v => v.lang.toLowerCase().startsWith("zh") && v.localService);
        const pool = localTw.length > 0 ? localTw : (localZh.length > 0 ? localZh : allTw);

        if (pool.length === 0) return;

        const malePattern = /zhiwei|yunjhe|yunxi|yunjian|kangkang|male|男/i;
        const femalePattern = /hsiaochen|hsiaoyu|hanhan|yating|meijia|ting-?ting|xiaoxiao|female|女/i;

        cachedMaleVoice = pool.find(v => malePattern.test(v.name)) || null;
        cachedFemaleVoice = pool.find(v => femalePattern.test(v.name) && v !== cachedMaleVoice) || null;

        if (!cachedFemaleVoice) {
            cachedFemaleVoice = pool.find(v => v !== cachedMaleVoice) || pool[0];
        }
        if (!cachedMaleVoice) {
            cachedMaleVoice = pool.find(v => v !== cachedFemaleVoice) || cachedFemaleVoice;
        }

        hasDistinctGenderVoices = Boolean(
            cachedMaleVoice && cachedFemaleVoice && cachedMaleVoice.name !== cachedFemaleVoice.name
        );
    }

    if ("speechSynthesis" in window) {
        resolveGenderVoices();
        window.speechSynthesis.onvoiceschanged = () => {
            cachedMaleVoice = null;
            cachedFemaleVoice = null;
            resolveGenderVoices();
        };
    }

    // 於使用者點擊同步堆疊內解鎖瀏覽器語音引擎，徹底避免非同步呼叫被靜音
    function unlockSpeechEngine() {
        if (!("speechSynthesis" in window)) return;
        const synth = window.speechSynthesis;
        if (synth.paused) synth.resume();
        resolveGenderVoices();
        try {
            const silent = new SpeechSynthesisUtterance(" ");
            silent.lang = "zh-TW";
            silent.volume = 0;
            silent.rate = 2.0;
            synth.speak(silent);
        } catch (_) {
            // 忽略瀏覽器個別限制
        }
    }

    function stopSpeech() {
        if (pendingSpeakTimer) {
            clearTimeout(pendingSpeakTimer);
            pendingSpeakTimer = null;
        }
        activeUtterances.length = 0;
        if ("speechSynthesis" in window) {
            window.speechSynthesis.cancel();
        }
    }

    /**
     * 安全發聲函式：支援男女雙聲道＋onDone 精準回呼（確保唱票唸完瞬間才啟動記票劃記！）
     */
    function safeSpeak(text, { gender = "male", rate = 1.12, interrupt = false, onDone = null } = {}) {
        let doneCalled = false;
        const notifyDone = () => {
            if (doneCalled) return;
            doneCalled = true;
            if (typeof onDone === "function") onDone();
        };

        if (!voiceEnabled || !("speechSynthesis" in window)) {
            setTimeout(notifyDone, 1350);
            return;
        }
        const synth = window.speechSynthesis;
        if (!cachedMaleVoice || !cachedFemaleVoice) {
            resolveGenderVoices();
        }

        // 保險計時器：避免極端瀏覽器情境漏發 onend 導致卡住
        const safetyTimer = setTimeout(notifyDone, 3600);

        const fireUtterance = (useCustomVoice) => {
            if (!voiceEnabled) {
                clearTimeout(safetyTimer);
                notifyDone();
                return;
            }
            if (synth.paused) synth.resume();

            const utter = new SpeechSynthesisUtterance(text);
            utter.lang = "zh-TW";

            if (useCustomVoice) {
                if (gender === "male" && cachedMaleVoice) utter.voice = cachedMaleVoice;
                if (gender === "female" && cachedFemaleVoice) utter.voice = cachedFemaleVoice;
            }

            if (gender === "male") {
                utter.pitch = (useCustomVoice && hasDistinctGenderVoices) ? 0.94 : 0.72;
            } else {
                utter.pitch = (useCustomVoice && hasDistinctGenderVoices) ? 1.08 : 1.26;
            }
            utter.rate = rate;
            utter.volume = 1.0;

            let started = false;
            activeUtterances.push(utter);
            const cleanup = () => {
                const idx = activeUtterances.indexOf(utter);
                if (idx !== -1) activeUtterances.splice(idx, 1);
            };
            utter.onstart = () => { started = true; };
            utter.onend = () => {
                cleanup();
                clearTimeout(safetyTimer);
                notifyDone();
            };
            utter.onerror = () => {
                cleanup();
                if (useCustomVoice && !started) {
                    fireUtterance(false);
                } else {
                    clearTimeout(safetyTimer);
                    notifyDone();
                }
            };

            synth.speak(utter);

            // 若 450ms 內尚未開始發聲且目前無其他語音佔用，自動以系統預設語音補發
            if (useCustomVoice) {
                setTimeout(() => {
                    if (!started && voiceEnabled && !synth.speaking) {
                        cleanup();
                        fireUtterance(false);
                    }
                }, 450);
            }
        };

        if (interrupt && (synth.speaking || synth.pending)) {
            stopSpeech();
            pendingSpeakTimer = setTimeout(() => {
                pendingSpeakTimer = null;
                fireUtterance(true);
            }, 60);
        } else {
            fireUtterance(true);
        }
    }

    // 正字五劃標準筆順視覺提示
    const ZHENG_STROKE_LABELS = [
        "第 1 筆：上橫（一）",
        "第 2 筆：中豎（ㄒ）",
        "第 3 筆：右短橫（上）",
        "第 4 筆：左短豎（止）",
        "第 5 筆：底長橫（湊成正字！）"
    ];

    /**
     * 階段 1 語音：唱票員（男聲）喊出「幾號 XXX 一票」，唸完立即觸發 onDone 啟動記票複誦＋劃記
     */
    function speakCallerVoice(candidateIdx, onDone) {
        if (candidateIdx === 3) {
            safeSpeak("無效票，一票！", { gender: "male", rate: 1.12, interrupt: false, onDone });
            return;
        }
        const candNames = ["一號，快樂鯉魚", "二號，秋老虎", "三號，公民神"];
        safeSpeak(`${candNames[candidateIdx]}，一票！`, { gender: "male", rate: 1.12, interrupt: false, onDone });
    }

    /**
     * 階段 2 語音：記票員（女聲）立刻接著念「幾號 XXX 一票」，同時邊念邊劃記正字
     */
    function speakTallyVoice(candidateIdx) {
        if (candidateIdx === 3) {
            safeSpeak("無效票，一票！", { gender: "female", rate: 1.15, interrupt: false });
            return;
        }
        const candNames = ["一號，快樂鯉魚", "二號，秋老虎", "三號，公民神"];
        safeSpeak(`${candNames[candidateIdx]}，一票！`, { gender: "female", rate: 1.15, interrupt: false });
    }

    // =========================================================================
    // 初始化 3D 場景引擎與開屏載入淡出
    // =========================================================================
    const viewer3D = new PollingStation3D(
        "canvas-container",
        "labels-container",
        (selectedStation) => {
            const list = getActiveStations();
            const idx = list.findIndex(s => s.id === selectedStation.id);
            if (idx !== -1) {
                currentStationIndex = idx;
            }
            visitedStations[currentMode].add(selectedStation.id);
            renderStationDetail(selectedStation, currentStationIndex, list.length);
            renderStationPills();
        }
    );

    // 3D 引擎完成首次渲染後平滑淡出開屏載入轉場
    const loaderEl = document.getElementById("scene-loader");
    if (loaderEl) {
        requestAnimationFrame(() => {
            setTimeout(() => {
                loaderEl.classList.add("fade-out");
            }, 320);
        });
    }

    // =========================================================================
    // 明暗雙主題切換（深海夜空版 / 淺色明亮簡報版，含 3D 場景光影同步與記憶）
    // =========================================================================
    const btnThemeToggle = document.getElementById("btn-theme-toggle");
    const themeToggleIcon = document.getElementById("theme-toggle-icon");
    const themeToggleLabel = document.getElementById("theme-toggle-label");
    let currentTheme = localStorage.getItem("polling_theme") || "dark";

    function applyTheme(theme) {
        currentTheme = theme === "light" ? "light" : "dark";
        document.documentElement.setAttribute("data-theme", currentTheme);
        localStorage.setItem("polling_theme", currentTheme);
        if (themeToggleIcon) {
            themeToggleIcon.className = currentTheme === "light" ? "fa-solid fa-moon" : "fa-solid fa-sun";
        }
        if (themeToggleLabel) {
            themeToggleLabel.textContent = currentTheme === "light" ? "深色版" : "淺色版";
        }
        if (viewer3D && typeof viewer3D.setTheme === "function") {
            viewer3D.setTheme(currentTheme);
        }
    }

    applyTheme(currentTheme);
    if (btnThemeToggle) {
        btnThemeToggle.addEventListener("click", () => {
            applyTheme(currentTheme === "dark" ? "light" : "dark");
        });
    }

    // =========================================================================
    // 即時開票看板 HUD、四步驟流水線指示燈與「正」字筆順顯微特寫畫布
    // =========================================================================
    const liveTallyHud = document.getElementById("live-tally-hud");
    const tallyHudRows = document.getElementById("tally-hud-rows");
    const tallyTotalEl = document.getElementById("tally-total-count");
    const zhengZoomCanvas = document.getElementById("zheng-zoom-canvas");
    const zhengZoomTarget = document.getElementById("zheng-zoom-target");
    const zhengZoomStroke = document.getElementById("zheng-zoom-stroke");

    function updateCountingPipelineUI(activeStage = -1) {
        const steps = document.querySelectorAll("#counting-pipeline-steps .pipe-step");
        steps.forEach(el => {
            const st = parseInt(el.dataset.stage, 10);
            el.classList.toggle("active", st === activeStage);
            el.classList.toggle("done", activeStage > st);
        });
    }

    function drawZhengZoomCanvas(strokeIdx = -1, progress = 1) {
        if (!zhengZoomCanvas) return;
        const ctx = zhengZoomCanvas.getContext("2d");
        const w = zhengZoomCanvas.width;
        const h = zhengZoomCanvas.height;
        const cx = w / 2;
        const cy = h / 2;
        const r = 38;

        ctx.clearRect(0, 0, w, h);
        ctx.fillStyle = "#fffbeb";
        ctx.fillRect(0, 0, w, h);

        // 輔助米字格線
        ctx.save();
        ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(cx, 8); ctx.lineTo(cx, h - 8);
        ctx.moveTo(8, cy); ctx.lineTo(w - 8, cy);
        ctx.stroke();
        ctx.restore();

        const strokes = [
            { x1: cx - r * 0.92, y1: cy - r * 0.88, x2: cx + r * 0.92, y2: cy - r * 0.88 },
            { x1: cx, y1: cy - r * 0.88, x2: cx, y2: cy + r * 0.88 },
            { x1: cx, y1: cy - r * 0.04, x2: cx + r * 0.84, y2: cy - r * 0.04 },
            { x1: cx - r * 0.58, y1: cy - r * 0.22, x2: cx - r * 0.58, y2: cy + r * 0.88 },
            { x1: cx - r * 1.05, y1: cy + r * 0.88, x2: cx + r * 1.05, y2: cy + r * 0.88 }
        ];

        // 淡灰預覽完整「正」字骨架
        ctx.save();
        ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
        ctx.lineWidth = 6;
        ctx.lineCap = "round";
        strokes.forEach(s => {
            ctx.beginPath();
            ctx.moveTo(s.x1, s.y1);
            ctx.lineTo(s.x2, s.y2);
            ctx.stroke();
        });
        ctx.restore();

        if (strokeIdx < 0) return;

        // 繪製已完成的前幾筆與正在書寫的當前筆劃
        ctx.save();
        ctx.lineCap = "round";
        for (let i = 0; i <= strokeIdx; i++) {
            const s = strokes[i];
            const isCurrent = i === strokeIdx;
            const p = isCurrent ? progress : 1;
            const ex = s.x1 + (s.x2 - s.x1) * p;
            const ey = s.y1 + (s.y2 - s.y1) * p;

            ctx.strokeStyle = isCurrent ? "#ff1e42" : "#dc2626";
            ctx.lineWidth = isCurrent ? 8 : 6.5;
            ctx.beginPath();
            ctx.moveTo(s.x1, s.y1);
            ctx.lineTo(ex, ey);
            ctx.stroke();

            if (isCurrent) {
                ctx.fillStyle = "rgba(255, 30, 66, 0.3)";
                ctx.beginPath();
                ctx.arc(ex, ey, 11, 0, Math.PI * 2);
                ctx.fill();
                ctx.fillStyle = "#ff1e42";
                ctx.beginPath();
                ctx.arc(ex, ey, 4.5, 0, Math.PI * 2);
                ctx.fill();
            }
        }
        ctx.restore();
    }

    drawZhengZoomCanvas(-1, 1);

    function renderLiveTallyHUD(counts, highlightIdx = -1) {
        if (!tallyHudRows || !tallyTotalEl) return;
        const total = counts.reduce((sum, val) => sum + val, 0);
        const maxCount = Math.max(1, ...counts);

        tallyHudRows.innerHTML = TALLY_CANDIDATES.map((cand, idx) => {
            const val = counts[idx] || 0;
            const pct = Math.round((val / maxCount) * 100);
            const isHL = idx === highlightIdx;
            return `
                <div class="tally-row ${isHL ? "highlight" : ""}">
                    <div class="tally-row-top">
                        <span class="tally-cand-name">
                            <span class="tally-cand-dot" style="background:${cand.color}"></span>
                            ${cand.label}
                        </span>
                        <span class="tally-cand-val">${val} 票</span>
                    </div>
                    <div class="tally-bar-bg">
                        <div class="tally-bar-fill" style="width:${pct}%; background:${cand.color}"></div>
                    </div>
                </div>
            `;
        }).join("");

        tallyTotalEl.textContent = `${total} 票`;
    }

    renderLiveTallyHUD(viewer3D.tallyCounts, -1);

    const btnResetTally = document.getElementById("btn-reset-tally");
    if (btnResetTally) {
        btnResetTally.addEventListener("click", () => {
            viewer3D.stopCountingSequence();
            const counts = viewer3D.resetTallyCounts();
            renderLiveTallyHUD(counts, -1);
            updateCountingPipelineUI(-1);
            drawZhengZoomCanvas(-1, 1);
            if (zhengZoomTarget) zhengZoomTarget.textContent = "已歸零 · 等待演練";
            if (zhengZoomStroke) zhengZoomStroke.textContent = "標準五劃：橫➔豎➔橫➔豎➔橫";
            if (countingToastText && !countingToast.classList.contains("hidden")) {
                countingToastText.textContent = "記票紙票數已歸零，可重新開始唱計票演練！";
            }
        });
    }

    // =========================================================================
    // 渲染右側站點清單、學習進度條與站點詳情卡
    // =========================================================================
    function updateLearningProgress(total) {
        const visitedCount = visitedStations[currentMode].size;
        const visitedText = document.getElementById("visited-progress-text");
        const progressFill = document.getElementById("learning-progress-fill");
        if (visitedText) {
            visitedText.textContent = `已探索 ${visitedCount} / ${total}`;
        }
        if (progressFill) {
            const pct = Math.min(100, Math.round((visitedCount / Math.max(1, total)) * 100));
            progressFill.style.width = `${pct}%`;
        }
    }

    function renderStationPills() {
        const list = getActiveStations();
        const container = document.getElementById("station-pills-list");
        const visitedSet = visitedStations[currentMode];
        container.innerHTML = "";

        list.forEach((st, idx) => {
            const isVisited = visitedSet.has(st.id);
            const isActive = idx === currentStationIndex;
            const btn = document.createElement("button");
            btn.className = `station-pill ${isActive ? "active" : ""} ${isVisited ? "visited" : ""}`;
            btn.style.setProperty("--pill-color", st.badgeColor);
            btn.innerHTML = `
                <span class="mono-num">${st.step}.</span>
                <i class="${st.icon}"></i>
                <span>${st.name.split("（")[0]}</span>
                ${isVisited ? '<i class="fa-solid fa-check visited-check" aria-hidden="true"></i>' : ""}
            `;
            btn.addEventListener("click", () => {
                stopAutoTour();
                currentStationIndex = idx;
                viewer3D.selectStation(st.id, true);
            });
            container.appendChild(btn);
        });

        updateLearningProgress(list.length);
    }

    function renderStationDetail(station, index, total) {
        document.getElementById("station-progress-text").textContent = `${index + 1} / ${total}`;

        const iconBox = document.getElementById("detail-icon-box");
        iconBox.style.background = station.badgeColor;
        document.getElementById("detail-icon").className = station.icon;

        document.getElementById("detail-category").innerHTML = `<i class="fa-solid fa-user-tag"></i> ${station.roleCategory}`;
        document.getElementById("detail-moduletag").innerHTML = `<i class="fa-solid fa-layer-group"></i> ${station.moduleTag}`;
        document.getElementById("detail-title").textContent = `${station.step}. ${station.name}`;
        document.getElementById("detail-summary").textContent = station.summary;

        // 若選取圈票處遮屏站點，顯示「掀開/放下遮簾」專屬互動按鈕
        const curtainBox = document.getElementById("curtain-inline-box");
        if (curtainBox) {
            curtainBox.classList.toggle("hidden", station.id !== "voting_booths");
        }

        const dutiesList = document.getElementById("detail-duties-list");
        dutiesList.innerHTML = station.duties
            .map(duty => `<li><i class="fa-solid fa-circle-check"></i><span>${formatDutyText(duty)}</span></li>`)
            .join("");

        // 切換站點微動效
        const detailCard = document.getElementById("station-detail-card");
        if (detailCard) {
            detailCard.classList.remove("animate-reveal");
            void detailCard.offsetWidth;
            detailCard.classList.add("animate-reveal");
            detailCard.scrollTop = 0;
        }
    }

    // 初始渲染第一站
    renderStationPills();
    renderStationDetail(HANDBOOK_DATA.pollingStations[0], 0, HANDBOOK_DATA.pollingStations.length);

    // =========================================================================
    // 模式切換 (投票所佈置 vs 開票所佈置) 與智慧工具列同步
    // =========================================================================
    const btnPolling = document.getElementById("btn-mode-polling");
    const btnCounting = document.getElementById("btn-mode-counting");
    const countingToast = document.getElementById("counting-toast");
    const countingToastIcon = document.getElementById("counting-toast-icon");
    const countingToastText = document.getElementById("counting-toast-text");
    const simBtn = document.getElementById("btn-simulate-flow");
    const simBtnIcon = document.getElementById("sim-btn-icon");
    const simBtnLabel = document.getElementById("sim-btn-label");

    function syncToolbarByMode(mode) {
        document.querySelectorAll("[data-only-mode]").forEach(el => {
            el.classList.toggle("hidden", el.dataset.onlyMode !== mode);
        });
        if (liveTallyHud) {
            liveTallyHud.classList.toggle("hidden", mode !== "counting");
        }
    }

    function updateSimButtonUI(active) {
        simBtn.classList.toggle("active", active);
        if (simBtnIcon) {
            simBtnIcon.className = active ? "fa-solid fa-stop" : "fa-solid fa-play";
        }
        simBtnLabel.textContent = active
            ? (currentMode === "polling" ? "停止動線模擬" : "停止唱計票")
            : (currentMode === "polling" ? "模擬投票動線" : "連續唱計票模擬");
    }

    function switchSceneMode(mode) {
        stopAutoTour();
        stopSpeech();
        currentMode = mode;
        currentStationIndex = 0;

        btnPolling.classList.toggle("active", mode === "polling");
        btnCounting.classList.toggle("active", mode === "counting");
        btnPolling.setAttribute("aria-selected", String(mode === "polling"));
        btnCounting.setAttribute("aria-selected", String(mode === "counting"));

        syncToolbarByMode(mode);
        updateSimButtonUI(false);
        countingToast.classList.add("hidden");
        countingToast.classList.remove("toast-voter");

        viewer3D.setMode(mode, true);
        if (mode === "counting") {
            renderLiveTallyHUD(viewer3D.tallyCounts, -1);
        }
        renderStationPills();
    }

    syncToolbarByMode("polling");
    btnPolling.addEventListener("click", () => switchSceneMode("polling"));
    btnCounting.addEventListener("click", () => switchSceneMode("counting"));

    // 上一站點 / 下一站點導覽函式
    function goPrevStation() {
        stopAutoTour();
        const list = getActiveStations();
        currentStationIndex = (currentStationIndex - 1 + list.length) % list.length;
        viewer3D.selectStation(list[currentStationIndex].id, true);
    }

    function goNextStation() {
        stopAutoTour();
        const list = getActiveStations();
        currentStationIndex = (currentStationIndex + 1) % list.length;
        viewer3D.selectStation(list[currentStationIndex].id, true);
    }

    document.getElementById("btn-prev-station").addEventListener("click", goPrevStation);
    document.getElementById("btn-next-station").addEventListener("click", goNextStation);

    // =========================================================================
    // 3D 視角、第一人稱導覽、標籤與互動模擬工具列控制
    // =========================================================================
    const btnViewFpv = document.getElementById("btn-view-fpv");
    const fpvBtnLabel = document.getElementById("fpv-btn-label");
    const controlsHintEl = document.getElementById("controls-hint");
    const defaultControlsHintHTML = controlsHintEl ? controlsHintEl.innerHTML : "";

    window.onFirstPersonModeChange = (isFpv) => {
        if (btnViewFpv) {
            btnViewFpv.classList.toggle("active", isFpv);
            btnViewFpv.setAttribute("aria-pressed", String(isFpv));
        }
        if (fpvBtnLabel) {
            fpvBtnLabel.textContent = isFpv ? "退出第一視角" : "第一視角";
        }
        if (controlsHintEl) {
            controlsHintEl.classList.toggle("fpv-active", isFpv);
            controlsHintEl.innerHTML = isFpv
                ? `<span><i class="fa-solid fa-street-view"></i> <strong>第一視角導覽中</strong></span>
                   <span class="hint-divider"></span>
                   <span><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> 自由步行</span>
                   <span><i class="fa-solid fa-computer-mouse"></i> 左鍵拖曳 360° 環視</span>
                   <span><kbd>Space</kbd> 雙眼跟隨模擬</span>
                   <span><kbd>V</kbd> 退出</span>`
                : defaultControlsHintHTML;
        }
    };

    document.getElementById("btn-view-overview").addEventListener("click", () => {
        stopAutoTour();
        viewer3D.resetCameraOverview();
    });

    document.getElementById("btn-view-top").addEventListener("click", () => {
        stopAutoTour();
        viewer3D.setTopDownView();
    });

    if (btnViewFpv) {
        btnViewFpv.addEventListener("click", () => {
            stopAutoTour();
            viewer3D.toggleFirstPersonView();
        });
    }

    const btnToggleLabels = document.getElementById("btn-toggle-labels");
    if (btnToggleLabels) {
        btnToggleLabels.addEventListener("click", () => {
            const visible = viewer3D.toggleLabelsVisibility();
            btnToggleLabels.classList.toggle("active", visible);
            btnToggleLabels.setAttribute("aria-pressed", String(visible));
        });
    }

    const btnToggleFlow = document.getElementById("btn-toggle-flow");
    btnToggleFlow.addEventListener("click", () => {
        const visible = viewer3D.toggleFlowHelpers();
        btnToggleFlow.classList.toggle("active", visible);
        btnToggleFlow.setAttribute("aria-pressed", String(visible));
    });

    // 掀開 / 放下圈票處遮簾按鈕與狀態同步
    const btnToggleCurtain = document.getElementById("btn-toggle-curtain");
    const curtainBtnIcon = document.getElementById("curtain-btn-icon");
    const curtainBtnLabel = document.getElementById("curtain-btn-label");
    const btnInlineCurtain = document.getElementById("btn-inline-curtain");
    const inlineCurtainIcon = document.getElementById("inline-curtain-icon");
    const inlineCurtainText = document.getElementById("inline-curtain-text");

    window.onCurtainStateChange = (isOpen) => {
        if (btnToggleCurtain) {
            btnToggleCurtain.classList.toggle("active", isOpen);
            curtainBtnIcon.className = isOpen ? "fa-solid fa-eye-slash" : "fa-solid fa-eye";
            curtainBtnLabel.textContent = isOpen ? "放下圈票遮簾" : "掀開遮簾展示";
        }
        if (btnInlineCurtain) {
            inlineCurtainIcon.className = isOpen ? "fa-solid fa-eye-slash" : "fa-solid fa-eye";
            inlineCurtainText.textContent = isOpen
                ? "放下圈票處遮簾（恢復秘密圈票狀態）"
                : "掀開圈票處遮簾（展示內部圈選工具與視障輔助器）";
        }
    };

    function handleCurtainToggleClick() {
        stopAutoTour();
        if (currentMode !== "polling") {
            switchSceneMode("polling");
        }
        if (viewer3D.selectedId !== "voting_booths") {
            viewer3D.selectStation("voting_booths", true);
            viewer3D.toggleBoothCurtains(true);
        } else {
            viewer3D.toggleBoothCurtains();
        }
    }

    if (btnToggleCurtain) btnToggleCurtain.addEventListener("click", handleCurtainToggleClick);
    if (btnInlineCurtain) btnInlineCurtain.addEventListener("click", handleCurtainToggleClick);

    // 啟動 / 停止動態模擬
    function handleToggleSimulation() {
        if (currentMode === "counting" && !viewer3D.simulatingFlow) {
            unlockSpeechEngine();
        }
        const active = viewer3D.toggleSimulation();
        updateSimButtonUI(active);
        if (!active) {
            stopSpeech();
            countingToast.classList.add("hidden");
            countingToast.classList.remove("toast-voter");
        } else if (currentMode === "counting") {
            countingToast.classList.remove("toast-voter");
            countingToastIcon.className = "fa-solid fa-volume-high";
            countingToast.classList.remove("hidden");
        } else {
            countingToast.classList.add("toast-voter");
            countingToastIcon.className = "fa-solid fa-person-walking";
            countingToastText.textContent = VOTER_SIM_STAGES[0];
            countingToast.classList.remove("hidden");
        }
    }

    simBtn.addEventListener("click", handleToggleSimulation);

    // 投票動線模擬階段回呼
    window.onVoterSimStage = (stageIdx) => {
        if (currentMode !== "polling") return;
        const msg = VOTER_SIM_STAGES[stageIdx] || VOTER_SIM_STAGES[0];
        countingToast.classList.add("toast-voter");
        countingToastIcon.className = "fa-solid fa-person-walking";
        countingToastText.textContent = msg;
        countingToast.classList.remove("hidden");
    };

    // 單次「單票完整演練（檢票➔唱票發聲➔記票劃正字➔整票）」按鈕
    const btnVoiceDemo = document.getElementById("btn-voice-demo");
    btnVoiceDemo.addEventListener("click", () => {
        stopAutoTour();
        stopSpeech();
        if (!voiceEnabled) {
            voiceEnabled = true;
            updateVoiceToggleUI();
        }
        unlockSpeechEngine();
        if (currentMode !== "counting") {
            switchSceneMode("counting");
        }
        // 切換至黃金開票舞台視角（同時看清檢票、唱票、記票牆劃正字與整票桌）
        viewer3D.focusCountingStage();
        countingToast.classList.remove("toast-voter");
        countingToastIcon.className = "fa-solid fa-volume-high";
        countingToast.classList.remove("hidden");
        viewer3D.triggerSingleCountingStep();
    });

    // 語音播報開關按鈕
    const btnVoiceToggle = document.getElementById("btn-voice-toggle");
    const voiceToggleIcon = document.getElementById("voice-toggle-icon");
    const voiceToggleLabel = document.getElementById("voice-toggle-label");

    function updateVoiceToggleUI() {
        btnVoiceToggle.classList.toggle("active", voiceEnabled);
        btnVoiceToggle.setAttribute("aria-pressed", String(voiceEnabled));
        voiceToggleIcon.className = voiceEnabled ? "fa-solid fa-volume-high" : "fa-solid fa-volume-xmark";
        voiceToggleLabel.textContent = voiceEnabled ? "語音開啟" : "語音靜音";
    }

    btnVoiceToggle.addEventListener("click", () => {
        voiceEnabled = !voiceEnabled;
        if (!voiceEnabled) stopSpeech();
        updateVoiceToggleUI();
    });

    // 四步驟開票流水線即時回呼（事件驅動：唱票男聲唸完瞬間才啟動記票女聲複誦＋紅筆劃記）
    window.onCountingStageChange = (stageIdx, candidateIdx, counts, strokeIdx, onCallerDone) => {
        updateCountingPipelineUI(stageIdx);
        countingToast.classList.remove("toast-voter");
        countingToast.classList.remove("hidden");
        const candLabel = TALLY_CANDIDATES[candidateIdx]?.label || "候選人";

        if (stageIdx === 0) {
            countingToastIcon.className = "fa-solid fa-hand-holding";
            countingToastText.textContent = "【① 檢票】檢票管理員自票匭逐張抽出選票，遞交唱票管理員...";
            if (zhengZoomTarget) zhengZoomTarget.textContent = "檢票員逐張抽票中...";
            if (zhengZoomStroke) zhengZoomStroke.textContent = "嚴守逐張檢取、不得成把抓取";
        } else if (stageIdx === 1) {
            countingToastIcon.className = "fa-solid fa-bullhorn";
            countingToastText.textContent = candidateIdx === 3
                ? "【② 唱票（男聲）】無效票，一票！（會同主任管理員與主任監察員認定）"
                : `【② 唱票（男聲）】「${candLabel}，一票！」（高舉選票面向參觀席左右展示）`;
            if (zhengZoomTarget) zhengZoomTarget.textContent = `唱票：${candLabel}`;
            if (zhengZoomStroke) zhengZoomStroke.textContent = "面向參觀席高舉展示並高聲唱呼";
            speakCallerVoice(candidateIdx, onCallerDone);
        } else if (stageIdx === 2) {
            countingToastIcon.className = "fa-solid fa-pen-nib";
            const strokeName = ZHENG_STROKE_LABELS[strokeIdx] || "";
            countingToastText.textContent = candidateIdx === 3
                ? `【③ 記票（女聲）】「無效票，一票！」➔ ${strokeName}（累計 ${counts[candidateIdx]} 票）`
                : `【③ 記票（女聲）】「${candLabel}，一票！」➔ ${strokeName}（累計 ${counts[candidateIdx]} 票）`;
            if (zhengZoomTarget) zhengZoomTarget.textContent = `${candLabel}（累計 ${counts[candidateIdx]} 票）`;
            if (zhengZoomStroke) zhengZoomStroke.textContent = strokeName;
            speakTallyVoice(candidateIdx);
        } else if (stageIdx === 3) {
            countingToastIcon.className = "fa-solid fa-layer-group";
            countingToastText.textContent = `【④ 整票計票】選票遞交左側整票桌分類疊放（${candLabel} · 每 100 張成 1 疊）`;
        }
    };

    // 記票員紅筆即時劃記「正」字進度回呼（雙畫面同步驅動 2D 顯微特寫畫布）
    window.onCountingStrokeProgress = (candidateIdx, strokeIdx, progress, totalCount) => {
        drawZhengZoomCanvas(strokeIdx, progress);
        if (zhengZoomTarget) {
            const candLabel = TALLY_CANDIDATES[candidateIdx]?.label || "";
            zhengZoomTarget.textContent = `${candLabel}（累計 ${totalCount} 票）`;
        }
    };

    // 開票票數更新回呼：即時刷新右上角統計看板長條圖
    window.onCountingCallTick = (candidateIdx, counts) => {
        renderLiveTallyHUD(counts, candidateIdx);
    };

    // 停電輔助照明模擬按鈕
    const btnEmergency = document.getElementById("btn-emergency-light");
    btnEmergency.addEventListener("click", () => {
        const isEmergency = viewer3D.toggleEmergencyLighting();
        btnEmergency.classList.toggle("active", isEmergency);
        btnEmergency.setAttribute("aria-pressed", String(isEmergency));
    });

    // 自動巡覽導覽功能
    const btnAutoTour = document.getElementById("btn-auto-tour");
    function stopAutoTour() {
        if (autoTourTimer) {
            clearInterval(autoTourTimer);
            autoTourTimer = null;
            btnAutoTour.classList.remove("active");
            btnAutoTour.setAttribute("aria-pressed", "false");
        }
    }

    btnAutoTour.addEventListener("click", () => {
        if (autoTourTimer) {
            stopAutoTour();
        } else {
            btnAutoTour.classList.add("active");
            btnAutoTour.setAttribute("aria-pressed", "true");
            const list = getActiveStations();
            viewer3D.selectStation(list[currentStationIndex].id, true);
            autoTourTimer = setInterval(() => {
                const activeList = getActiveStations();
                currentStationIndex = (currentStationIndex + 1) % activeList.length;
                viewer3D.selectStation(activeList[currentStationIndex].id, true);
            }, 4200);
        }
    });

    // 行動裝置抽屜展開/收合控制
    const sidebar = document.getElementById("info-sidebar");
    const drawerBtn = document.getElementById("btn-mobile-drawer");
    const drawerChevron = document.getElementById("drawer-chevron");
    drawerBtn.addEventListener("click", () => {
        const isOpen = sidebar.classList.toggle("open");
        drawerChevron.className = isOpen ? "fa-solid fa-chevron-down" : "fa-solid fa-chevron-up";
    });

    // =========================================================================
    // 知識庫 Modals 渲染與互動 (SOP 時間軸、秩序與無障礙規範、實務隨堂測驗)
    // =========================================================================
    function renderWorkflowModal(key = "dayBefore") {
        const wf = HANDBOOK_DATA.workflows[key];
        const body = document.getElementById("workflow-content-body");
        body.innerHTML = `
            <h3 class="rules-section-title"><i class="${wf.icon}"></i> ${wf.title}</h3>
            <div class="timeline-list">
                ${wf.steps.map(st => `
                    <div class="timeline-card">
                        <div class="timeline-num">${st.num}</div>
                        <div class="timeline-info">
                            <h4>${st.title}</h4>
                            <p>${st.desc}</p>
                        </div>
                    </div>
                `).join("")}
            </div>
        `;
    }

    document.querySelectorAll(".workflow-tab-btn").forEach(btn => {
        btn.addEventListener("click", () => {
            document.querySelectorAll(".workflow-tab-btn").forEach(b => b.classList.remove("active"));
            btn.classList.add("active");
            renderWorkflowModal(btn.dataset.wf);
        });
    });

    function renderRulesModal() {
        const body = document.getElementById("rules-content-body");
        body.innerHTML = `
            <h3 class="rules-section-title"><i class="fa-solid fa-ban"></i> 維持投開票所秩序：六大法定禁令與開票攝錄規範</h3>
            <div class="rules-grid">
                ${HANDBOOK_DATA.regulations.prohibitedActs.map(item => `
                    <div class="rule-card">
                        <div class="rule-card-head">
                            <i class="${item.icon}"></i>
                            <h4>${item.title}</h4>
                        </div>
                        <p>${item.desc}</p>
                    </div>
                `).join("")}
            </div>
            <h3 class="rules-section-title"><i class="fa-solid fa-hands-holding-child"></i> 無障礙與友善育兒投票環境規範（含 6 歲以下兒童隨同規定）</h3>
            <div class="rules-grid">
                ${HANDBOOK_DATA.regulations.accessibilityRules.map(item => `
                    <div class="rule-card access">
                        <div class="rule-card-head">
                            <i class="${item.icon}"></i>
                            <h4>${item.title}</h4>
                        </div>
                        <p>${item.desc}</p>
                    </div>
                `).join("")}
            </div>
        `;
    }

    // 隨堂測驗狀態與即時評分系統
    let quizAnswered = 0;
    let quizCorrect = 0;

    function updateQuizScoreboard() {
        const total = HANDBOOK_DATA.quizQuestions.length;
        const score = Math.round((quizCorrect / total) * 100);
        const board = document.getElementById("quiz-scoreboard");
        if (!board) return;

        board.innerHTML = `
            <div class="quiz-stats-group">
                <span class="quiz-stat-pill">
                    <i class="fa-solid fa-list-check"></i>
                    <span>作答進度：<strong class="mono-num">${quizAnswered} / ${total}</strong></span>
                </span>
                <span class="quiz-stat-pill correct-pill">
                    <i class="fa-solid fa-circle-check"></i>
                    <span>答對：<strong class="mono-num">${quizCorrect}</strong> 題</span>
                </span>
                <span class="quiz-stat-pill score-pill">
                    <i class="fa-solid fa-award"></i>
                    <span>目前得分：<strong class="mono-num">${score}</strong> 分</span>
                </span>
            </div>
            <button id="btn-retry-quiz" class="quiz-retry-btn" type="button">
                <i class="fa-solid fa-rotate-right"></i>
                <span>重新測驗</span>
            </button>
        `;

        const retryBtn = document.getElementById("btn-retry-quiz");
        if (retryBtn) {
            retryBtn.addEventListener("click", () => {
                renderQuizModal();
                const body = document.getElementById("quiz-content-body");
                if (body) body.scrollTop = 0;
            });
        }
    }

    function showQuizCompletionBanner() {
        const total = HANDBOOK_DATA.quizQuestions.length;
        const score = Math.round((quizCorrect / total) * 100);
        const body = document.getElementById("quiz-content-body");
        if (!body || body.querySelector(".quiz-result-banner")) return;

        let rankTitle = "選務新手 · 建議複習 3D 站點";
        let rankDesc = "建議再巡覽一次 3D 投票所與開票所站點，熟悉法定細節後再次挑戰！";
        if (score === 100) {
            rankTitle = "金牌主任管理員等級（滿分通關！）";
            rankDesc = "太棒了！您對現行選務法規、門禁動線、無障礙規範與唱計票流程皆瞭若指掌。";
        } else if (score >= 80) {
            rankTitle = "資深選務達人等級（優秀表現）";
            rankDesc = "表現優異！僅差一點點就能達成滿分，可檢視上方實務解析補強細節。";
        } else if (score >= 60) {
            rankTitle = "合格選務工作員等級";
            rankDesc = "已具備基礎選務觀念，建議針對答錯題目的實務解析多加複習。";
        }

        const banner = document.createElement("div");
        banner.className = "quiz-result-banner";
        banner.innerHTML = `
            <div class="quiz-result-info">
                <h3><i class="fa-solid fa-trophy"></i> ${rankTitle}</h3>
                <p>本次測驗共答對 ${quizCorrect} / ${total} 題（總分 ${score} 分）。${rankDesc}</p>
            </div>
        `;
        body.prepend(banner);
        body.scrollTo({ top: 0, behavior: "smooth" });
    }

    function renderQuizModal() {
        quizAnswered = 0;
        quizCorrect = 0;
        updateQuizScoreboard();

        const body = document.getElementById("quiz-content-body");
        body.innerHTML = HANDBOOK_DATA.quizQuestions.map((item, qIdx) => `
            <div class="quiz-card" data-qidx="${qIdx}">
                <div class="quiz-q"><i class="fa-solid fa-circle-question"></i> 第 ${qIdx + 1} 題：${item.q}</div>
                <div class="quiz-options">
                    ${item.options.map((opt, oIdx) => `
                        <button class="quiz-opt-btn" data-q="${qIdx}" data-o="${oIdx}">
                            <i class="fa-regular fa-circle"></i>
                            <span>${opt}</span>
                        </button>
                    `).join("")}
                </div>
                <div id="quiz-exp-${qIdx}" class="quiz-explain hidden">
                    <i class="fa-solid fa-lightbulb"></i> <strong>實務解析：</strong>${item.explanation}
                </div>
            </div>
        `).join("");

        body.querySelectorAll(".quiz-opt-btn").forEach(btn => {
            btn.addEventListener("click", () => {
                const qIdx = parseInt(btn.dataset.q, 10);
                const oIdx = parseInt(btn.dataset.o, 10);
                const qData = HANDBOOK_DATA.quizQuestions[qIdx];
                const card = btn.closest(".quiz-card");

                if (card.dataset.answered === "true") return;
                card.dataset.answered = "true";

                quizAnswered++;
                if (oIdx === qData.answer) {
                    quizCorrect++;
                }

                card.querySelectorAll(".quiz-opt-btn").forEach((b, idx) => {
                    b.disabled = true;
                    const icon = b.querySelector("i");
                    if (idx === qData.answer) {
                        b.classList.add("correct");
                        icon.className = "fa-solid fa-circle-check";
                    } else if (idx === oIdx && oIdx !== qData.answer) {
                        b.classList.add("wrong");
                        icon.className = "fa-solid fa-circle-xmark";
                    }
                });

                document.getElementById(`quiz-exp-${qIdx}`).classList.remove("hidden");
                updateQuizScoreboard();

                if (quizAnswered === HANDBOOK_DATA.quizQuestions.length) {
                    showQuizCompletionBanner();
                }
            });
        });
    }

    // 初始化所有 Modal 內容並綁定開關事件
    renderWorkflowModal("dayBefore");
    renderRulesModal();
    renderQuizModal();

    function closeAllModals() {
        document.querySelectorAll(".modal-backdrop").forEach(m => m.classList.add("hidden"));
    }

    function hasOpenModal() {
        return Array.from(document.querySelectorAll(".modal-backdrop")).some(m => !m.classList.contains("hidden"));
    }

    document.querySelectorAll("[data-modal]").forEach(btn => {
        btn.addEventListener("click", () => {
            const targetId = btn.dataset.modal;
            document.getElementById(targetId).classList.remove("hidden");
        });
    });

    document.querySelectorAll("[data-close]").forEach(btn => {
        btn.addEventListener("click", () => {
            btn.closest(".modal-backdrop").classList.add("hidden");
        });
    });

    document.querySelectorAll(".modal-backdrop").forEach(backdrop => {
        backdrop.addEventListener("click", (e) => {
            if (e.target === backdrop) {
                backdrop.classList.add("hidden");
            }
        });
    });

    // =========================================================================
    // 鍵盤快捷鍵與第一人稱 WASD 步行控制
    // =========================================================================
    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
            if (hasOpenModal()) {
                closeAllModals();
            } else if (viewer3D.firstPersonMode) {
                viewer3D.exitFirstPersonView(true);
            }
            return;
        }
        if (hasOpenModal()) return;
        const tag = document.activeElement?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA") return;

        const lower = e.key.toLowerCase();
        if (viewer3D.firstPersonMode && (lower === "w" || lower === "a" || lower === "s" || lower === "d")) {
            viewer3D.setFpvKey(lower, true);
            return;
        }

        if (e.key === "ArrowLeft") {
            e.preventDefault();
            goPrevStation();
        } else if (e.key === "ArrowRight") {
            e.preventDefault();
            goNextStation();
        } else if (e.key === " ") {
            if (tag === "BUTTON") return;
            e.preventDefault();
            handleToggleSimulation();
        } else if (lower === "v") {
            stopAutoTour();
            viewer3D.toggleFirstPersonView();
        } else if (lower === "r") {
            stopAutoTour();
            viewer3D.resetCameraOverview();
        } else if (lower === "t") {
            stopAutoTour();
            viewer3D.setTopDownView();
        } else if (lower === "c") {
            handleCurtainToggleClick();
        } else if (lower === "l") {
            if (btnToggleLabels) btnToggleLabels.click();
        } else if (/^[1-8]$/.test(e.key)) {
            const targetIdx = parseInt(e.key, 10) - 1;
            const list = getActiveStations();
            if (targetIdx < list.length) {
                stopAutoTour();
                currentStationIndex = targetIdx;
                viewer3D.selectStation(list[targetIdx].id, true);
            }
        }
    });

    document.addEventListener("keyup", (e) => {
        const lower = e.key.toLowerCase();
        if (lower === "w" || lower === "a" || lower === "s" || lower === "d") {
            viewer3D.setFpvKey(lower, false);
        }
    });

    window.addEventListener("blur", () => {
        ["w", "a", "s", "d"].forEach(k => viewer3D.setFpvKey(k, false));
    });

    // =========================================================================
    // 左下角吉祥物自由拖曳功能 (支援滑鼠與觸控，雙擊回到左下角原位)
    // =========================================================================
    const mascot = document.getElementById("draggable-mascot");
    let isDraggingMascot = false;
    let dragOffsetX = 0;
    let dragOffsetY = 0;

    mascot.addEventListener("pointerdown", (e) => {
        isDraggingMascot = true;
        mascot.setPointerCapture(e.pointerId);
        const rect = mascot.getBoundingClientRect();
        dragOffsetX = e.clientX - rect.left;
        dragOffsetY = e.clientY - rect.top;
        mascot.style.transition = "none";
    });

    mascot.addEventListener("pointermove", (e) => {
        if (!isDraggingMascot) return;
        const maxX = window.innerWidth - mascot.offsetWidth;
        const maxY = window.innerHeight - mascot.offsetHeight;
        const newLeft = Math.max(0, Math.min(maxX, e.clientX - dragOffsetX));
        const newTop = Math.max(0, Math.min(maxY, e.clientY - dragOffsetY));

        mascot.style.left = `${newLeft}px`;
        mascot.style.top = `${newTop}px`;
        mascot.style.bottom = "auto";
        mascot.style.right = "auto";
    });

    const endMascotDrag = (e) => {
        if (!isDraggingMascot) return;
        isDraggingMascot = false;
        if (e.pointerId !== undefined && mascot.hasPointerCapture(e.pointerId)) {
            mascot.releasePointerCapture(e.pointerId);
        }
        mascot.style.transition = "transform 0.15s ease";
    };

    mascot.addEventListener("pointerup", endMascotDrag);
    mascot.addEventListener("pointercancel", endMascotDrag);

    // 雙擊吉祥物回到左下角原位
    mascot.addEventListener("dblclick", () => {
        mascot.style.transition = "all 0.35s cubic-bezier(0.22, 1, 0.36, 1)";
        mascot.style.left = "";
        mascot.style.top = "";
        mascot.style.bottom = "";
        mascot.style.right = "";
    });

    // 視窗縮放時確保已拖曳之吉祥物不會超出畫面邊界
    window.addEventListener("resize", () => {
        if (mascot.style.top && mascot.style.top !== "auto") {
            const rect = mascot.getBoundingClientRect();
            const maxX = Math.max(0, window.innerWidth - mascot.offsetWidth);
            const maxY = Math.max(0, window.innerHeight - mascot.offsetHeight);
            if (rect.left > maxX) mascot.style.left = `${maxX}px`;
            if (rect.top > maxY) mascot.style.top = `${maxY}px`;
        }
    });
});
