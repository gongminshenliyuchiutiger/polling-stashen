/**
 * 投開票所選務實境教學系統 - 3D 互動導覽場景引擎 (Three.js + GSAP)
 * 負責建構投票所模式、開票所模式、3D 人物與設施模型、動態模擬動畫與相機導覽控制
 */

class PollingStation3D {
    constructor(containerId, labelsContainerId, onSelectStation) {
        this.container = document.getElementById(containerId);
        this.labelsContainer = document.getElementById(labelsContainerId);
        this.onSelectStation = onSelectStation;

        this.mode = "polling"; // 'polling' | 'counting'
        this.selectedId = null;
        this.showFlowHelpers = true;
        this.labelsVisible = true;
        this.emergencyLightMode = false;
        this.simulatingFlow = false;
        this.firstPersonMode = false;
        this.fpvKeys = { w: false, a: false, s: false, d: false };
        this._fpvForward = new THREE.Vector3();
        this._fpvRight = new THREE.Vector3();
        this._fpvMove = new THREE.Vector3();
        this._fpvUp = new THREE.Vector3(0, 1, 0);
        this.curtainsOpen = false;
        this.boothCurtains = [];

        this.interactables = [];
        this.stationGroups = new Map();
        this.labelElements = new Map();
        this.animatedCharacters = [];

        // 計票模擬狀態與四步驟開票流水線
        this.tallyCounts = [13, 8, 17, 1];
        this.tallyCanvas = null;
        this.tallyTexture = null;
        this.callingTimer = 0;
        this.isCountingStepRunning = false;
        this.activeStrokeAnim = null; // { candidateIdx, strokeIdx, progress }
        this.countingActors = {};
        this.voterSimProgress = 0;
        this.lastVoterStage = -1;

        // 預先快取常用向量與路徑點，避免動畫迴圈產生 GC 壓力
        this._projVec = new THREE.Vector3();
        this._voterWaypoints = [
            new THREE.Vector3(-6.6, 0, 8.2), // 1. 入口進入
            new THREE.Vector3(-6.4, 0, 6.2), // 2. 查驗身分證 & 放手機
            new THREE.Vector3(-4.6, 0, 1.4), // 3. 領票處簽章領票
            new THREE.Vector3(-0.2, 0, -2.1), // 4. 2m~2.5m 等候線
            new THREE.Vector3(0.0, 0, -4.6), // 5. 圈票處遮屏圈票
            new THREE.Vector3(5.4, 0, -0.8), // 6. 投票匭投票
            new THREE.Vector3(6.6, 0, 8.2)   // 7. 出口離開
        ];
        this._lastHoverCheck = 0;
        this._hoveredStationId = null;

        this.clock = new THREE.Clock();
        this.raycaster = new THREE.Raycaster();
        this.mouse = new THREE.Vector2();
        this.pointerDownPos = new THREE.Vector2();

        this.initScene();
        this.buildArchitecture();
        this.buildPollingScene();
        this.buildCountingScene();
        this.setMode("polling", false);
        this.bindEvents();
        this.animate();
    }

    initScene() {
        const width = this.container.clientWidth || window.innerWidth;
        const height = this.container.clientHeight || window.innerHeight;

        this.scene = new THREE.Scene();
        this.scene.background = new THREE.Color(0x0b1222);
        this.scene.fog = new THREE.FogExp2(0x0b1222, 0.0135);

        this.camera = new THREE.PerspectiveCamera(44, width / height, 0.1, 130);
        this.camera.position.set(0, 14.5, 19.5);

        this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
        this.renderer.setSize(width, height);
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        this.renderer.shadowMap.enabled = true;
        this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        this.renderer.outputEncoding = THREE.sRGBEncoding;
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.renderer.toneMappingExposure = 1.04;
        this.container.appendChild(this.renderer.domElement);

        this.controls = new THREE.OrbitControls(this.camera, this.renderer.domElement);
        this.controls.enableDamping = true;
        this.controls.dampingFactor = 0.065;
        this.controls.maxPolarAngle = Math.PI / 2 - 0.04;
        this.controls.minDistance = 3.2;
        this.controls.maxDistance = 36;
        this.controls.target.set(0, 1.0, 0.5);

        // 電影級多層次燈光系統（半球自然光 + 暖陽主光 + 冷藍輪廓光 + 室內柔光）
        this.ambientLight = new THREE.AmbientLight(0xf1f5f9, 0.38);
        this.scene.add(this.ambientLight);

        this.hemiLight = new THREE.HemisphereLight(0xf8fafc, 0x1e293b, 0.52);
        this.hemiLight.position.set(0, 20, 0);
        this.scene.add(this.hemiLight);

        this.mainDirLight = new THREE.DirectionalLight(0xfffbeb, 0.92);
        this.mainDirLight.position.set(8, 18, 12);
        this.mainDirLight.castShadow = true;
        this.mainDirLight.shadow.mapSize.width = 2048;
        this.mainDirLight.shadow.mapSize.height = 2048;
        this.mainDirLight.shadow.camera.near = 1;
        this.mainDirLight.shadow.camera.far = 48;
        const d = 14.5;
        this.mainDirLight.shadow.camera.left = -d;
        this.mainDirLight.shadow.camera.right = d;
        this.mainDirLight.shadow.camera.top = d;
        this.mainDirLight.shadow.camera.bottom = -d;
        this.mainDirLight.shadow.bias = -0.0004;
        this.scene.add(this.mainDirLight);

        this.fillLight = new THREE.DirectionalLight(0x7dd3fc, 0.36);
        this.fillLight.position.set(-12, 10, -10);
        this.scene.add(this.fillLight);

        // 室內中央柔和頂光（提升桌面與人物立體感）
        this.ceilingLight = new THREE.PointLight(0xfff7ed, 0.32, 26, 1.6);
        this.ceilingLight.position.set(0, 6.2, 0.5);
        this.scene.add(this.ceilingLight);

        // 停電緊急輔助照明燈與體積光束 (預設關閉)
        this.emergencySpot1 = new THREE.SpotLight(0xfef08a, 0, 24, Math.PI / 3.2, 0.45, 1);
        this.emergencySpot1.position.set(-6, 5.2, -5.8);
        this.emergencySpot1.target.position.set(-1, 0, -1);
        this.scene.add(this.emergencySpot1);
        this.scene.add(this.emergencySpot1.target);

        this.emergencySpot2 = new THREE.SpotLight(0xfef08a, 0, 24, Math.PI / 3.2, 0.45, 1);
        this.emergencySpot2.position.set(6, 5.2, -5.8);
        this.emergencySpot2.target.position.set(2, 0, 0);
        this.scene.add(this.emergencySpot2);
        this.scene.add(this.emergencySpot2.target);

        // 緊急照明柔光錐體（增添停電演練臨場感）
        this.emergencyBeams = [];
        [
            { from: new THREE.Vector3(-6, 5.05, -6.5), to: new THREE.Vector3(-1, 0.2, -1) },
            { from: new THREE.Vector3(6, 5.05, -6.5), to: new THREE.Vector3(2, 0.2, 0) }
        ].forEach(({ from, to }) => {
            const dist = from.distanceTo(to);
            const coneGeo = new THREE.ConeGeometry(3.4, dist, 28, 1, true);
            coneGeo.translate(0, -dist / 2, 0);
            coneGeo.rotateX(-Math.PI / 2);
            const coneMat = new THREE.MeshBasicMaterial({
                color: 0xfef08a,
                transparent: true,
                opacity: 0,
                depthWrite: false,
                blending: THREE.AdditiveBlending,
                side: THREE.DoubleSide
            });
            const cone = new THREE.Mesh(coneGeo, coneMat);
            cone.position.copy(from);
            cone.lookAt(to);
            this.scene.add(cone);
            this.emergencyBeams.push(coneMat);
        });

        // 雙層科技感高亮光環（內環＋外層擴散波紋）
        this.highlightGroup = new THREE.Group();
        this.highlightGroup.position.y = 0.04;
        this.highlightGroup.visible = false;

        const ringGeo = new THREE.RingGeometry(1.02, 1.32, 48);
        ringGeo.rotateX(-Math.PI / 2);
        const ringMat = new THREE.MeshBasicMaterial({
            color: 0x38bdf8,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: 0.9,
            depthWrite: false
        });
        this.highlightRing = new THREE.Mesh(ringGeo, ringMat);
        this.highlightGroup.add(this.highlightRing);

        const outerGeo = new THREE.RingGeometry(1.36, 1.52, 48);
        outerGeo.rotateX(-Math.PI / 2);
        const outerMat = new THREE.MeshBasicMaterial({
            color: 0x38bdf8,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: 0.45,
            depthWrite: false
        });
        this.highlightOuterRing = new THREE.Mesh(outerGeo, outerMat);
        this.highlightGroup.add(this.highlightOuterRing);

        this.scene.add(this.highlightGroup);
    }

    // 工具：繪製高解析度 Canvas 文字貼圖（支援各向異性過濾與 sRGB，斜角觀看依舊清晰）
    createSignTexture(width, height, drawCallback) {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        drawCallback(ctx, width, height);
        const tex = new THREE.CanvasTexture(canvas);
        tex.encoding = THREE.sRGBEncoding;
        if (this.renderer) {
            tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
        }
        tex.needsUpdate = true;
        return tex;
    }

    // 建構建築主體（地板、牆面、出入口、走廊、緊急照明設備）
    buildArchitecture() {
        this.archGroup = new THREE.Group();
        this.scene.add(this.archGroup);

        // 外部地面基座
        const baseGeo = new THREE.BoxGeometry(24, 0.4, 20);
        const baseMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.9 });
        const baseMesh = new THREE.Mesh(baseGeo, baseMat);
        baseMesh.position.set(0, -0.22, 1);
        baseMesh.receiveShadow = true;
        this.archGroup.add(baseMesh);

        // 室內木質磁磚地板貼圖
        const floorTex = this.createSignTexture(512, 512, (ctx, w, h) => {
            ctx.fillStyle = "#f8fafc";
            ctx.fillRect(0, 0, w, h);
            ctx.strokeStyle = "#e2e8f0";
            ctx.lineWidth = 4;
            const step = 64;
            for (let i = 0; i <= w; i += step) {
                ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, h); ctx.stroke();
                ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(w, i); ctx.stroke();
            }
        });
        floorTex.wrapS = THREE.RepeatWrapping;
        floorTex.wrapT = THREE.RepeatWrapping;
        floorTex.repeat.set(6, 5);

        const floorGeo = new THREE.PlaneGeometry(20, 14);
        const floorMat = new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.65 });
        const floor = new THREE.Mesh(floorGeo, floorMat);
        floor.rotation.x = -Math.PI / 2;
        floor.receiveShadow = true;
        this.archGroup.add(floor);

        // 走廊地板 (前方出入口外)
        const corridorGeo = new THREE.PlaneGeometry(20, 3.6);
        const corridorMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.8 });
        const corridor = new THREE.Mesh(corridorGeo, corridorMat);
        corridor.rotation.x = -Math.PI / 2;
        corridor.position.set(0, 0.005, 8.8);
        corridor.receiveShadow = true;
        this.archGroup.add(corridor);

        // 牆體材質
        const wallMat = new THREE.MeshStandardMaterial({ color: 0xfef9c3, roughness: 0.75 });
        const wainscotMat = new THREE.MeshStandardMaterial({ color: 0xd9f99d, roughness: 0.7 });

        // 後牆 (Z = -7)
        const backWall = new THREE.Mesh(new THREE.BoxGeometry(20.4, 5.6, 0.35), wallMat);
        backWall.position.set(0, 2.8, -7);
        backWall.receiveShadow = true;
        this.archGroup.add(backWall);

        const backWainscot = new THREE.Mesh(new THREE.BoxGeometry(20.1, 1.2, 0.38), wainscotMat);
        backWainscot.position.set(0, 0.6, -6.98);
        this.archGroup.add(backWainscot);

        // 左牆 (X = -10)
        const leftWall = new THREE.Mesh(new THREE.BoxGeometry(0.35, 5.6, 14.3), wallMat);
        leftWall.position.set(-10, 2.8, 0);
        leftWall.receiveShadow = true;
        this.archGroup.add(leftWall);

        // 右牆 (X = 10)
        const rightWall = new THREE.Mesh(new THREE.BoxGeometry(0.35, 5.6, 14.3), wallMat);
        rightWall.position.set(10, 2.8, 0);
        rightWall.receiveShadow = true;
        this.archGroup.add(rightWall);

        // 前方矮隔牆 (Z = 7，留出左側入口 X=-8..-5 與右側出口 X=5..8)
        const frontWallMat = new THREE.MeshStandardMaterial({
            color: 0xe2e8f0,
            roughness: 0.6,
            transparent: true,
            opacity: 0.55
        });
        const fwLeft = new THREE.Mesh(new THREE.BoxGeometry(1.6, 2.2, 0.28), frontWallMat);
        fwLeft.position.set(-9.2, 1.1, 7.0);
        this.archGroup.add(fwLeft);

        const fwCenter = new THREE.Mesh(new THREE.BoxGeometry(9.6, 1.3, 0.28), frontWallMat);
        fwCenter.position.set(0, 0.65, 7.0);
        this.archGroup.add(fwCenter);

        const fwRight = new THREE.Mesh(new THREE.BoxGeometry(1.6, 2.2, 0.28), frontWallMat);
        fwRight.position.set(9.2, 1.1, 7.0);
        this.archGroup.add(fwRight);

        // 入口處與出口處門框標示牌
        this.buildDoorwayArch(-6.6, 7.0, "入 口 處", "#0284c7", "ENTRANCE");
        this.buildDoorwayArch(6.6, 7.0, "出 口 處", "#059669", "EXIT");

        // 後牆上方緊急輔助照明燈具模型 (停電時開啟輔助照明設備)
        this.emergencyLampMeshes = [];
        [-6, 6].forEach(xPos => {
            const lampBox = new THREE.Mesh(
                new THREE.BoxGeometry(0.9, 0.35, 0.25),
                new THREE.MeshStandardMaterial({ color: 0x334155 })
            );
            lampBox.position.set(xPos, 5.1, -6.75);
            this.archGroup.add(lampBox);

            const bulbMat = new THREE.MeshBasicMaterial({ color: 0x475569 });
            const bulb1 = new THREE.Mesh(new THREE.SphereGeometry(0.14, 16, 16), bulbMat);
            bulb1.position.set(xPos - 0.22, 5.1, -6.6);
            const bulb2 = new THREE.Mesh(new THREE.SphereGeometry(0.14, 16, 16), bulbMat);
            bulb2.position.set(xPos + 0.22, 5.1, -6.6);
            this.archGroup.add(bulb1, bulb2);
            this.emergencyLampMeshes.push(bulbMat);
        });
    }

    buildDoorwayArch(x, z, title, colorHex, subText) {
        const group = new THREE.Group();
        group.position.set(x, 0, z);

        const pillarMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.5 });
        const pLeft = new THREE.Mesh(new THREE.BoxGeometry(0.22, 3.2, 0.32), pillarMat);
        pLeft.position.set(-1.6, 1.6, 0);
        const pRight = new THREE.Mesh(new THREE.BoxGeometry(0.22, 3.2, 0.32), pillarMat);
        pRight.position.set(1.6, 1.6, 0);
        group.add(pLeft, pRight);

        const signTex = this.createSignTexture(512, 128, (ctx, w, h) => {
            ctx.fillStyle = colorHex;
            ctx.fillRect(0, 0, w, h);
            ctx.strokeStyle = "#ffffff";
            ctx.lineWidth = 8;
            ctx.strokeRect(8, 8, w - 16, h - 16);
            ctx.fillStyle = "#ffffff";
            ctx.font = "bold 52px 'Microsoft JhengHei', sans-serif";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(`${title} (${subText})`, w / 2, h / 2);
        });
        const header = new THREE.Mesh(
            new THREE.BoxGeometry(3.44, 0.72, 0.36),
            new THREE.MeshBasicMaterial({ map: signTex })
        );
        header.position.set(0, 3.2, 0);
        group.add(header);
        this.archGroup.add(group);
    }

    // 建立精緻 3D 人物模型
    createPersonMesh(options = {}) {
        const {
            shirtColor = 0x3b82f6,
            pantsColor = 0x1e293b,
            skinColor = 0xfde68a,
            hairColor = 0x1f2937,
            isSeated = false,
            isPolice = false,
            hasGlasses = false,
            badgeColor = 0xfef08a,
            inWheelchair = false
        } = options;

        const group = new THREE.Group();

        // 精細自然比例人物身體（肩寬上衣 + 白色襯衫領口 + 腰帶 + 工作證）
        const torsoY = isSeated ? 0.94 : 1.14;
        const torsoMat = new THREE.MeshStandardMaterial({ color: shirtColor, roughness: 0.55 });
        const skinMat = new THREE.MeshStandardMaterial({ color: skinColor, roughness: 0.48 });

        // 上半身軀幹（自然扁圓肩寬比例，告別圓柱雪人感）
        const torsoGeo = new THREE.CylinderGeometry(0.24, 0.21, 0.64, 18);
        const torso = new THREE.Mesh(torsoGeo, torsoMat);
        torso.scale.set(1.12, 1.0, 0.72);
        torso.position.y = torsoY;
        torso.castShadow = true;
        group.add(torso);

        // 圓潤肩膀弧度
        const shoulderBar = new THREE.Mesh(new THREE.SphereGeometry(0.22, 14, 12), torsoMat);
        shoulderBar.scale.set(1.22, 0.46, 0.74);
        shoulderBar.position.set(0, torsoY + 0.27, 0);
        group.add(shoulderBar);

        // 白色襯衫領口細節
        const collarMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.4 });
        const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.145, 0.08, 14), collarMat);
        collar.position.set(0, torsoY + 0.34, 0.02);
        group.add(collar);

        // 深色腰帶
        const belt = new THREE.Mesh(
            new THREE.CylinderGeometry(0.215, 0.215, 0.06, 16),
            new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.4 })
        );
        belt.scale.set(1.12, 1.0, 0.74);
        belt.position.set(0, torsoY - 0.30, 0);
        group.add(belt);

        // 工作證名牌（胸前俐落掛牌）
        if (!inWheelchair) {
            const badge = new THREE.Mesh(
                new THREE.BoxGeometry(0.13, 0.09, 0.025),
                new THREE.MeshStandardMaterial({ color: badgeColor, roughness: 0.35 })
            );
            badge.position.set(0.11, torsoY + 0.14, 0.18);
            group.add(badge);
        }

        // 自然頸部
        const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.085, 0.14, 12), skinMat);
        neck.position.set(0, torsoY + 0.41, 0);
        group.add(neck);

        // 自然橢圓頭部群組（含雙耳、眉毛、眼睛、眼白、鼻子、微笑嘴巴）
        const headGroup = new THREE.Group();
        headGroup.position.set(0, torsoY + 0.62, 0.01);

        const headMesh = new THREE.Mesh(new THREE.SphereGeometry(0.195, 22, 22), skinMat);
        headMesh.scale.set(0.92, 1.06, 0.95);
        headMesh.castShadow = true;
        headGroup.add(headMesh);

        // 左右雙耳
        const earGeo = new THREE.SphereGeometry(0.036, 10, 10);
        const earL = new THREE.Mesh(earGeo, skinMat);
        earL.scale.set(0.6, 1.15, 0.8);
        earL.position.set(-0.175, -0.01, -0.01);
        const earR = earL.clone();
        earR.position.x = 0.175;
        headGroup.add(earL, earR);

        // 精細眼睛（眼白＋黑瞳孔＋自然眉毛）
        const scleraMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
        const pupilMat = new THREE.MeshBasicMaterial({ color: 0x0f172a });
        const browMat = new THREE.MeshBasicMaterial({ color: hairColor });
        [-0.062, 0.062].forEach(ex => {
            const sclera = new THREE.Mesh(new THREE.SphereGeometry(0.026, 10, 10), scleraMat);
            sclera.scale.set(1.05, 0.9, 0.55);
            sclera.position.set(ex, 0.02, 0.17);
            const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.016, 10, 10), pupilMat);
            pupil.position.set(ex, 0.02, 0.181);
            const brow = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.012, 0.012), browMat);
            brow.position.set(ex, 0.062, 0.174);
            headGroup.add(sclera, pupil, brow);
        });

        // 小巧立體鼻子與微笑嘴角
        const nose = new THREE.Mesh(new THREE.SphereGeometry(0.022, 8, 8), skinMat);
        nose.scale.set(0.85, 1.1, 1.15);
        nose.position.set(0, -0.015, 0.188);
        const mouth = new THREE.Mesh(
            new THREE.TorusGeometry(0.032, 0.007, 8, 14, Math.PI),
            new THREE.MeshBasicMaterial({ color: 0xb91c1c })
        );
        mouth.rotation.z = Math.PI;
        mouth.position.set(0, -0.055, 0.168);
        headGroup.add(nose, mouth);

        // 細緻金屬框眼鏡
        if (hasGlasses) {
            const frameMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.6, roughness: 0.3 });
            const gL = new THREE.Mesh(new THREE.TorusGeometry(0.042, 0.006, 8, 18), frameMat);
            gL.position.set(-0.062, 0.02, 0.194);
            const gR = new THREE.Mesh(new THREE.TorusGeometry(0.042, 0.006, 8, 18), frameMat);
            gR.position.set(0.062, 0.02, 0.194);
            const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.007, 0.007), frameMat);
            bridge.position.set(0, 0.024, 0.194);
            headGroup.add(gL, gR, bridge);
        }

        // 自然立體髮型或警察大盤帽
        const hairMat = new THREE.MeshStandardMaterial({ color: hairColor, roughness: 0.78 });
        if (isPolice) {
            const cap = new THREE.Mesh(
                new THREE.CylinderGeometry(0.22, 0.195, 0.12, 18),
                new THREE.MeshStandardMaterial({ color: 0x1e3a8a, roughness: 0.5 })
            );
            cap.position.set(0, 0.19, 0);
            const visor = new THREE.Mesh(
                new THREE.BoxGeometry(0.26, 0.03, 0.18),
                new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.3 })
            );
            visor.position.set(0, 0.135, 0.14);
            const goldStar = new THREE.Mesh(
                new THREE.SphereGeometry(0.028, 10, 10),
                new THREE.MeshBasicMaterial({ color: 0xfacc15 })
            );
            goldStar.position.set(0, 0.195, 0.21);
            headGroup.add(cap, visor, goldStar);
        } else {
            // 頭頂與後腦覆蓋髮型 + 自然斜瀏海
            const hairCap = new THREE.Mesh(
                new THREE.SphereGeometry(0.205, 18, 16, 0, Math.PI * 2, 0, Math.PI * 0.62),
                hairMat
            );
            hairCap.scale.set(0.95, 1.06, 1.0);
            hairCap.position.set(0, 0.02, -0.015);
            hairCap.rotation.x = -0.22;
            const hairBack = new THREE.Mesh(
                new THREE.SphereGeometry(0.19, 14, 12),
                hairMat
            );
            hairBack.scale.set(0.96, 0.92, 0.65);
            hairBack.position.set(0, -0.02, -0.09);
            const bangs = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.055, 0.07), hairMat);
            bangs.position.set(0.01, 0.135, 0.14);
            bangs.rotation.z = -0.08;
            headGroup.add(hairCap, hairBack, bangs);
        }

        group.add(headGroup);
        const head = headGroup;

        // 自然雙臂（圓潤肩關節 + 上臂衣袖 + 膚色前臂 + 圓潤手掌）
        const shoulderGeo = new THREE.SphereGeometry(0.068, 12, 12);
        const upperArmGeo = new THREE.CylinderGeometry(0.058, 0.052, 0.26, 12);
        const foreArmGeo = new THREE.CylinderGeometry(0.048, 0.042, 0.24, 12);
        const handGeo = new THREE.SphereGeometry(0.052, 12, 12);

        const buildArm = (side) => {
            const pivot = new THREE.Group();
            pivot.position.set(side * 0.30, torsoY + 0.25, 0.01);
            const sh = new THREE.Mesh(shoulderGeo, torsoMat);
            const upArm = new THREE.Mesh(upperArmGeo, torsoMat);
            upArm.position.set(side * 0.02, -0.13, 0);
            upArm.rotation.z = -side * 0.08;
            const loArm = new THREE.Mesh(foreArmGeo, skinMat);
            loArm.position.set(side * 0.035, -0.36, 0.01);
            const hand = new THREE.Mesh(handGeo, skinMat);
            hand.position.set(side * 0.04, -0.49, 0.015);
            pivot.add(sh, upArm, loArm, hand);
            return { pivot, hand };
        };

        const leftArm = buildArm(-1);
        const rightArm = buildArm(1);
        const leftArmPivot = leftArm.pivot;
        const rightArmPivot = rightArm.pivot;
        const handL = leftArm.hand;
        const handR = rightArm.hand;

        group.add(leftArmPivot, rightArmPivot);
        group.userData.rig = {
            torso,
            head,
            leftArmPivot,
            rightArmPivot,
            handL,
            handR
        };

        // 腿部與鞋子（站姿、坐姿、輪椅皆有完整腿鞋比例）
        const legMat = new THREE.MeshStandardMaterial({ color: pantsColor, roughness: 0.72 });
        const shoeMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.45 });
        const shoeGeo = new THREE.BoxGeometry(0.11, 0.075, 0.20);

        if (inWheelchair) {
            const wheelMat = new THREE.MeshStandardMaterial({ color: 0x334155 });
            const rimMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8 });
            [-0.36, 0.36].forEach(wx => {
                const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.38, 0.04, 12, 24), wheelMat);
                wheel.rotation.y = Math.PI / 2;
                wheel.position.set(wx, 0.42, 0);
                const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 0.02, 16), rimMat);
                hub.rotation.z = Math.PI / 2;
                hub.position.set(wx, 0.42, 0);
                group.add(wheel, hub);
            });
            const seat = new THREE.Mesh(
                new THREE.BoxGeometry(0.68, 0.08, 0.65),
                new THREE.MeshStandardMaterial({ color: 0x0284c7 })
            );
            seat.position.set(0, 0.55, 0.05);
            const back = new THREE.Mesh(
                new THREE.BoxGeometry(0.68, 0.65, 0.08),
                new THREE.MeshStandardMaterial({ color: 0x0284c7 })
            );
            back.position.set(0, 0.9, -0.25);
            group.add(seat, back);
        } else if (isSeated) {
            // 坐姿椅與自然彎曲雙腿＋皮鞋
            const chairMat = new THREE.MeshStandardMaterial({ color: 0x64748b });
            const seat = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.06, 0.55), chairMat);
            seat.position.set(0, 0.52, 0);
            const back = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.55, 0.06), chairMat);
            back.position.set(0, 0.82, -0.25);
            const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.52, 8), chairMat);
            pole.position.set(0, 0.26, 0);
            group.add(seat, back, pole);

            [-0.12, 0.12].forEach(lx => {
                const thigh = new THREE.Mesh(new THREE.CylinderGeometry(0.082, 0.075, 0.34, 12), legMat);
                thigh.rotation.x = Math.PI / 2;
                thigh.position.set(lx, 0.60, 0.16);
                const shin = new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.062, 0.46, 12), legMat);
                shin.position.set(lx, 0.34, 0.30);
                const shoe = new THREE.Mesh(shoeGeo, shoeMat);
                shoe.position.set(lx, 0.06, 0.34);
                group.add(thigh, shin, shoe);
            });
        } else {
            const legGeo = new THREE.CylinderGeometry(0.088, 0.072, 0.74, 14);
            [-0.115, 0.115].forEach(lx => {
                const leg = new THREE.Mesh(legGeo, legMat);
                leg.position.set(lx, 0.42, 0);
                leg.castShadow = true;
                const shoe = new THREE.Mesh(shoeGeo, shoeMat);
                shoe.position.set(lx, 0.04, 0.04);
                group.add(leg, shoe);
            });
        }

        this.animatedCharacters.push({ mesh: group, baseY: group.position.y, phase: Math.random() * Math.PI * 2 });
        return group;
    }

    // 建立辦公桌模型
    createDeskMesh(width = 1.8, depth = 0.9, height = 0.78, topColor = 0xfbbf24) {
        const group = new THREE.Group();
        const top = new THREE.Mesh(
            new THREE.BoxGeometry(width, 0.08, depth),
            new THREE.MeshStandardMaterial({ color: topColor, roughness: 0.55 })
        );
        top.position.y = height;
        top.castShadow = true;
        top.receiveShadow = true;
        group.add(top);

        const legMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.6 });
        const legGeo = new THREE.CylinderGeometry(0.04, 0.04, height, 10);
        const offsets = [
            [-width / 2 + 0.1, -depth / 2 + 0.1],
            [width / 2 - 0.1, -depth / 2 + 0.1],
            [-width / 2 + 0.1, depth / 2 - 0.1],
            [width / 2 - 0.1, depth / 2 - 0.1]
        ];
        offsets.forEach(([lx, lz]) => {
            const leg = new THREE.Mesh(legGeo, legMat);
            leg.position.set(lx, height / 2, lz);
            leg.castShadow = true;
            group.add(leg);
        });
        return group;
    }

    // 建立圈票處遮屏模型 (一般 / 無障礙輪椅專用)
    createVotingBoothMesh(isWheelchair = false, isInteractiveDemo = false) {
        const group = new THREE.Group();
        const tableH = isWheelchair ? 0.72 : 0.92;
        const boothW = isWheelchair ? 1.55 : 1.25;
        const boothD = 1.05;
        const screenH = 1.05;

        const frameMat = new THREE.MeshStandardMaterial({
            color: isWheelchair ? 0xbae6fd : 0xe0f2fe,
            roughness: 0.45
        });
        const borderMat = new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.4 });

        // 桌板
        const table = new THREE.Mesh(new THREE.BoxGeometry(boothW, 0.06, boothD), frameMat);
        table.position.y = tableH;
        table.castShadow = true;
        group.add(table);

        // 桌腳
        const legGeo = new THREE.CylinderGeometry(0.035, 0.035, tableH, 10);
        [
            [-boothW / 2 + 0.08, -boothD / 2 + 0.08],
            [boothW / 2 - 0.08, -boothD / 2 + 0.08],
            [-boothW / 2 + 0.08, boothD / 2 - 0.08],
            [boothW / 2 - 0.08, boothD / 2 - 0.08]
        ].forEach(([lx, lz]) => {
            const leg = new THREE.Mesh(legGeo, borderMat);
            leg.position.set(lx, tableH / 2, lz);
            group.add(leg);
        });

        // 遮屏三面擋板 (缺口朝向 Z+ 出入口工作人員方向)
        const backPanel = new THREE.Mesh(new THREE.BoxGeometry(boothW, screenH, 0.05), frameMat);
        backPanel.position.set(0, tableH + screenH / 2, -boothD / 2 + 0.025);
        backPanel.castShadow = true;
        group.add(backPanel);

        const leftPanel = new THREE.Mesh(new THREE.BoxGeometry(0.05, screenH, boothD), frameMat);
        leftPanel.position.set(-boothW / 2 + 0.025, tableH + screenH / 2, 0);
        leftPanel.castShadow = true;
        group.add(leftPanel);

        const rightPanel = new THREE.Mesh(new THREE.BoxGeometry(0.05, screenH, boothD), frameMat);
        rightPanel.position.set(boothW / 2 - 0.025, tableH + screenH / 2, 0);
        rightPanel.castShadow = true;
        group.add(rightPanel);

        // 圈選工具與紅色印台 (中央互動圈票處改由動態蓋章選票接管，避免靜態物件穿模)
        const inkPad = new THREE.Mesh(
            new THREE.BoxGeometry(0.22, 0.05, 0.16),
            new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.4 })
        );
        inkPad.position.set(0.32, tableH + 0.045, -0.08);
        group.add(inkPad);

        if (!isInteractiveDemo) {
            const stampTool = new THREE.Mesh(
                new THREE.CylinderGeometry(0.026, 0.028, 0.16, 14),
                new THREE.MeshStandardMaterial({ color: 0xe11d48, roughness: 0.35 })
            );
            stampTool.position.set(0.16, tableH + 0.10, -0.08);
            const ballotSample = new THREE.Mesh(
                new THREE.BoxGeometry(0.26, 0.01, 0.34),
                new THREE.MeshBasicMaterial({ color: 0xffffff })
            );
            ballotSample.position.set(-0.08, tableH + 0.035, 0.05);
            group.add(stampTool, ballotSample);
        }

        // 視障投票輔助器 (無障礙遮屏配備)
        if (isWheelchair) {
            const brailleAid = new THREE.Mesh(
                new THREE.BoxGeometry(0.34, 0.025, 0.26),
                new THREE.MeshStandardMaterial({ color: 0xfde047, roughness: 0.4 })
            );
            brailleAid.position.set(-0.34, tableH + 0.045, 0.12);
            group.add(brailleAid);

            // 無障礙輪椅標誌貼圖 (使用 Font Awesome \uf193 圖示與文字)
            const wcTex = this.createSignTexture(256, 256, (ctx, w, h) => {
                ctx.fillStyle = "#e0f2fe";
                ctx.fillRect(0, 0, w, h);
                ctx.strokeStyle = "#0284c7";
                ctx.lineWidth = 10;
                ctx.strokeRect(12, 12, w - 24, h - 24);
                ctx.fillStyle = "#0369a1";
                ctx.font = "900 84px 'Font Awesome 6 Free'";
                ctx.textAlign = "center";
                ctx.fillText("\uf193", w / 2, 125);
                ctx.font = "bold 30px 'Microsoft JhengHei', sans-serif";
                ctx.fillText("無障礙圈票處", w / 2, 205);
            });
            const wcSign = new THREE.Mesh(
                new THREE.PlaneGeometry(0.75, 0.75),
                new THREE.MeshBasicMaterial({ map: wcTex, side: THREE.DoubleSide })
            );
            wcSign.position.set(0, tableH + screenH / 2, -boothD / 2 + 0.06);
            group.add(wcSign);
        } else {
            // 一般圈票處規定標語貼紙
            const ruleTex = this.createSignTexture(256, 256, (ctx, w, h) => {
                ctx.fillStyle = "#fef9c3";
                ctx.fillRect(0, 0, w, h);
                ctx.strokeStyle = "#ca8a04";
                ctx.lineWidth = 8;
                ctx.strokeRect(8, 8, w - 16, h - 16);
                ctx.fillStyle = "#dc2626";
                ctx.font = "bold 28px 'Microsoft JhengHei', sans-serif";
                ctx.textAlign = "center";
                ctx.fillText("圈票處規定", w / 2, 48);
                ctx.fillStyle = "#1e293b";
                ctx.font = "bold 20px 'Microsoft JhengHei', sans-serif";
                ctx.fillText("1.請用圈選工具圈選", w / 2, 95);
                ctx.fillText("2.蓋私章或指印無效", w / 2, 135);
                ctx.fillText("3.禁止窺視刺探圈選", w / 2, 175);
                ctx.fillText("4.圈選後勿出示他人", w / 2, 215);
            });
            const ruleSign = new THREE.Mesh(
                new THREE.PlaneGeometry(0.72, 0.72),
                new THREE.MeshBasicMaterial({ map: ruleTex, side: THREE.DoubleSide })
            );
            ruleSign.position.set(0, tableH + screenH / 2, -boothD / 2 + 0.06);
            group.add(ruleSign);
        }

        // =====================================================================
        // 圈票處隱私遮簾 (可掀開 / 放下展示內部圈選工具與規定標示)
        // =====================================================================
        const rodY = tableH + screenH - 0.02;
        const rodZ = boothD / 2 - 0.02;

        // 金屬窗簾橫桿
        const curtainRod = new THREE.Mesh(
            new THREE.CylinderGeometry(0.022, 0.022, boothW + 0.06, 12),
            new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.7, roughness: 0.25 })
        );
        curtainRod.rotation.z = Math.PI / 2;
        curtainRod.position.set(0, rodY, rodZ);
        group.add(curtainRod);

        // 遮簾布料皺褶貼圖
        const curtainTex = this.createSignTexture(256, 384, (ctx, w, h) => {
            const grad = ctx.createLinearGradient(0, 0, w, 0);
            for (let i = 0; i <= 8; i++) {
                grad.addColorStop(i / 8, i % 2 === 0 ? "#1e3a8a" : "#2563eb");
            }
            ctx.fillStyle = grad;
            ctx.fillRect(0, 0, w, h);

            // 底部金色滾邊與秘密投票字樣
            ctx.fillStyle = "#facc15";
            ctx.fillRect(0, h - 38, w, 14);
            ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
            ctx.font = "bold 26px 'Microsoft JhengHei', sans-serif";
            ctx.textAlign = "center";
            ctx.fillText("秘密圈票遮簾", w / 2, h / 2);
        });

        const curtainMat = new THREE.MeshStandardMaterial({
            map: curtainTex,
            roughness: 0.65,
            side: THREE.DoubleSide
        });

        const curtainH = screenH - 0.06;
        const halfW = (boothW - 0.08) / 2;

        // 左半片遮簾 (以頂部橫桿為旋轉軸心，方便向上掀開與向側邊拉開)
        const leftPivot = new THREE.Group();
        leftPivot.position.set(-halfW / 2, rodY, rodZ);
        const leftCloth = new THREE.Mesh(
            new THREE.BoxGeometry(halfW - 0.01, curtainH, 0.025),
            curtainMat
        );
        leftCloth.position.set(0, -curtainH / 2, 0);
        leftCloth.castShadow = true;
        leftPivot.add(leftCloth);
        group.add(leftPivot);

        // 右半片遮簾 (以頂部橫桿為旋轉軸心)
        const rightPivot = new THREE.Group();
        rightPivot.position.set(halfW / 2, rodY, rodZ);
        const rightCloth = new THREE.Mesh(
            new THREE.BoxGeometry(halfW - 0.01, curtainH, 0.025),
            curtainMat
        );
        rightCloth.position.set(0, -curtainH / 2, 0);
        rightCloth.castShadow = true;
        rightPivot.add(rightCloth);
        group.add(rightPivot);

        this.boothCurtains.push({
            leftPivot,
            rightPivot,
            baseHalfW: halfW / 2,
            boothEdgeX: (boothW / 2) - 0.1
        });

        return group;
    }

    // 建立投票匭模型 (含選舉種類顏色識別貼紙與投入口)
    createBallotBoxMesh() {
        const group = new THREE.Group();

        // 底座墊高台
        const stand = new THREE.Mesh(
            new THREE.BoxGeometry(1.4, 0.45, 1.05),
            new THREE.MeshStandardMaterial({ color: 0x78350f, roughness: 0.7 })
        );
        stand.position.y = 0.225;
        stand.castShadow = true;
        group.add(stand);

        // 投票匭本體
        const boxBody = new THREE.Mesh(
            new THREE.BoxGeometry(1.15, 0.95, 0.85),
            new THREE.MeshStandardMaterial({ color: 0xfef3c7, roughness: 0.4 })
        );
        boxBody.position.y = 0.92;
        boxBody.castShadow = true;
        group.add(boxBody);

        // 投票匭上蓋與雙投入口
        const lid = new THREE.Mesh(
            new THREE.BoxGeometry(1.2, 0.12, 0.9),
            new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.4, roughness: 0.3 })
        );
        lid.position.y = 1.42;
        group.add(lid);

        [-0.26, 0.26].forEach(sx => {
            const slot = new THREE.Mesh(
                new THREE.BoxGeometry(0.28, 0.04, 0.08),
                new THREE.MeshBasicMaterial({ color: 0x0f172a })
            );
            slot.position.set(sx, 1.47, 0);
            group.add(slot);
        });

        // 投票匭正面識別貼紙 (國旗標誌 + 選舉種類顏色識別貼紙)
        const boxTex = this.createSignTexture(512, 384, (ctx, w, h) => {
            ctx.fillStyle = "#fef3c7";
            ctx.fillRect(0, 0, w, h);
            ctx.strokeStyle = "#b45309";
            ctx.lineWidth = 12;
            ctx.strokeRect(10, 10, w - 20, h - 20);

            // 顏色識別貼紙條 (粉紅、淺黃、淺藍)
            ctx.fillStyle = "#f472b6";
            ctx.fillRect(36, 36, 130, 55);
            ctx.fillStyle = "#facc15";
            ctx.fillRect(190, 36, 130, 55);
            ctx.fillStyle = "#38bdf8";
            ctx.fillRect(344, 36, 130, 55);

            ctx.fillStyle = "#dc2626";
            ctx.fillRect(180, 120, 152, 100);
            ctx.fillStyle = "#1d4ed8";
            ctx.fillRect(180, 120, 76, 52);
            ctx.fillStyle = "#ffffff";
            ctx.beginPath();
            ctx.arc(218, 146, 16, 0, Math.PI * 2);
            ctx.fill();

            ctx.fillStyle = "#dc2626";
            ctx.font = "bold 54px 'Microsoft JhengHei', sans-serif";
            ctx.textAlign = "center";
            ctx.fillText("投 票 匭", w / 2, 295);
            ctx.fillStyle = "#475569";
            ctx.font = "bold 24px 'Microsoft JhengHei', sans-serif";
            ctx.fillText("公開查驗加封 · 顏色識別貼紙", w / 2, 345);
        });

        const frontFace = new THREE.Mesh(
            new THREE.PlaneGeometry(1.08, 0.85),
            new THREE.MeshBasicMaterial({ map: boxTex })
        );
        frontFace.position.set(0, 0.92, 0.43);
        group.add(frontFace);

        return group;
    }

    // 註冊可互動 3D 站點與對應 HTML 懸浮標籤
    registerInteractiveStation(stationData, parentGroup, targetMeshGroup) {
        targetMeshGroup.userData.stationId = stationData.id;
        targetMeshGroup.traverse(child => {
            if (child.isMesh) {
                child.userData.stationId = stationData.id;
                this.interactables.push(child);
            }
        });
        parentGroup.add(targetMeshGroup);
        this.stationGroups.set(stationData.id, {
            data: stationData,
            group: targetMeshGroup,
            mode: parentGroup === this.pollingGroup ? "polling" : "counting"
        });
    }

    // 建構【模式一：投票所之佈置】3D 物件
    buildPollingScene() {
        this.pollingGroup = new THREE.Group();
        this.scene.add(this.pollingGroup);

        const stations = HANDBOOK_DATA.pollingStations;

        // 1. 入口處與禁帶手機標示 + 手機放置籃 + 無障礙坡道
        const entranceGroup = new THREE.Group();
        // 投開票所銜稱直立牌
        const titleTex = this.createSignTexture(256, 512, (ctx, w, h) => {
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, w, h);
            ctx.strokeStyle = "#dc2626";
            ctx.lineWidth = 14;
            ctx.strokeRect(10, 10, w - 20, h - 20);
            ctx.fillStyle = "#1e293b";
            ctx.font = "bold 36px 'Microsoft JhengHei', sans-serif";
            ctx.textAlign = "center";
            const lines = ["第", "0168", "投", "開", "票", "所"];
            lines.forEach((ch, idx) => ctx.fillText(ch, w / 2, 85 + idx * 70));
        });
        const titleBoard = new THREE.Mesh(
            new THREE.BoxGeometry(0.75, 1.8, 0.12),
            new THREE.MeshBasicMaterial({ map: titleTex })
        );
        titleBoard.position.set(-8.6, 1.2, 7.35);
        entranceGroup.add(titleBoard);

        // 禁止攜帶未關機手機標語牌 & 手機放置籃桌
        const phoneSignTex = this.createSignTexture(512, 384, (ctx, w, h) => {
            ctx.fillStyle = "#fef2f2";
            ctx.fillRect(0, 0, w, h);
            ctx.strokeStyle = "#dc2626";
            ctx.lineWidth = 16;
            ctx.strokeRect(12, 12, w - 24, h - 24);
            ctx.fillStyle = "#dc2626";
            ctx.font = "bold 42px 'Microsoft JhengHei', sans-serif";
            ctx.textAlign = "center";
            ctx.fillText("禁帶未關機手機入場", w / 2, 82);
            ctx.fillStyle = "#1e293b";
            ctx.font = "bold 28px 'Microsoft JhengHei', sans-serif";
            ctx.fillText("請先關機或放入手機放置籃", w / 2, 155);
            ctx.fillText("禁穿戴競選服飾 · 6歲以下可隨同", w / 2, 215);
            ctx.fillStyle = "#2563eb";
            ctx.fillText("【 手機放置籃代管處 】", w / 2, 305);
        });
        const phoneSign = new THREE.Mesh(
            new THREE.BoxGeometry(1.25, 0.95, 0.1),
            new THREE.MeshBasicMaterial({ map: phoneSignTex })
        );
        phoneSign.position.set(-7.6, 1.35, 6.2);
        phoneSign.rotation.y = 0.35;
        entranceGroup.add(phoneSign);

        // 手機放置籃與小桌
        const basketTable = this.createDeskMesh(0.8, 0.6, 0.72, 0xe2e8f0);
        basketTable.position.set(-7.2, 0, 7.6);
        const phoneBasket = new THREE.Mesh(
            new THREE.BoxGeometry(0.45, 0.18, 0.35),
            new THREE.MeshStandardMaterial({ color: 0x0284c7 })
        );
        phoneBasket.position.set(-7.2, 0.82, 7.6);
        entranceGroup.add(basketTable, phoneBasket);

        // 無障礙坡道
        const ramp = new THREE.Mesh(
            new THREE.BoxGeometry(2.6, 0.12, 1.4),
            new THREE.MeshStandardMaterial({ color: 0x38bdf8 })
        );
        ramp.position.set(-6.6, 0.04, 7.9);
        ramp.rotation.x = 0.06;
        entranceGroup.add(ramp);

        this.registerInteractiveStation(stations[0], this.pollingGroup, entranceGroup);

        // 2. 查驗身分證管理員 & 警衛人員
        const idClerkGroup = new THREE.Group();
        const idDesk = this.createDeskMesh(1.2, 0.75, 0.75, 0xfbbf24);
        idDesk.position.set(-5.6, 0, 6.3);
        idClerkGroup.add(idDesk);

        const idClerk = this.createPersonMesh({ shirtColor: 0x2563eb, isSeated: true, hairColor: 0x1e293b });
        idClerk.position.set(-5.6, 0, 5.7);
        idClerkGroup.add(idClerk);

        const policeOfficer = this.createPersonMesh({ shirtColor: 0x1e3a8a, pantsColor: 0x0f172a, isPolice: true });
        policeOfficer.position.set(-8.2, 0, 5.8);
        policeOfficer.rotation.y = 0.3;
        idClerkGroup.add(policeOfficer);

        this.registerInteractiveStation(stations[1], this.pollingGroup, idClerkGroup);

        // 3. 領票處 (管理員 ×2、監察員 ×2、選舉人名冊、選舉票)
        const issuingGroup = new THREE.Group();
        const issuingDesk1 = this.createDeskMesh(1.6, 0.9, 0.78, 0xfcd34d);
        issuingDesk1.position.set(-5.8, 0, 2.2);
        issuingDesk1.rotation.y = Math.PI / 2;
        const issuingDesk2 = this.createDeskMesh(1.6, 0.9, 0.78, 0xfcd34d);
        issuingDesk2.position.set(-5.8, 0, 0.4);
        issuingDesk2.rotation.y = Math.PI / 2;
        issuingGroup.add(issuingDesk1, issuingDesk2);

        // 桌面選舉人名冊與選票疊
        const rosterBook = new THREE.Mesh(
            new THREE.BoxGeometry(0.45, 0.06, 0.35),
            new THREE.MeshStandardMaterial({ color: 0xf97316 })
        );
        rosterBook.position.set(-5.7, 0.85, 2.2);
        const ballotStack1 = new THREE.Mesh(
            new THREE.BoxGeometry(0.35, 0.08, 0.25),
            new THREE.MeshStandardMaterial({ color: 0xfbcfe8 })
        );
        ballotStack1.position.set(-5.7, 0.85, 0.6);
        const ballotStack2 = new THREE.Mesh(
            new THREE.BoxGeometry(0.35, 0.08, 0.25),
            new THREE.MeshStandardMaterial({ color: 0xfef08a })
        );
        ballotStack2.position.set(-5.7, 0.85, 0.15);
        issuingGroup.add(rosterBook, ballotStack1, ballotStack2);

        // 領票處管理員 2 位 (坐姿面向右方動線)
        const clerk1 = this.createPersonMesh({ shirtColor: 0xec4899, isSeated: true });
        clerk1.position.set(-6.55, 0, 2.2);
        clerk1.rotation.y = Math.PI / 2;
        const clerk2 = this.createPersonMesh({ shirtColor: 0x3b82f6, isSeated: true });
        clerk2.position.set(-6.55, 0, 0.4);
        clerk2.rotation.y = Math.PI / 2;

        // 領票處監察員 2 位 (後方站立監督)
        const sup1 = this.createPersonMesh({ shirtColor: 0x16a34a, hasGlasses: true });
        sup1.position.set(-7.65, 0, 2.2);
        sup1.rotation.y = Math.PI / 2;
        const sup2 = this.createPersonMesh({ shirtColor: 0x0d9488 });
        sup2.position.set(-7.65, 0, 0.4);
        sup2.rotation.y = Math.PI / 2;
        issuingGroup.add(clerk1, clerk2, sup1, sup2);

        this.registerInteractiveStation(stations[2], this.pollingGroup, issuingGroup);

        // 4. 2m~2.5m 等候線與圈票處管理員 & 監察員
        const waitingGroup = new THREE.Group();
        const lineTex = this.createSignTexture(512, 128, (ctx, w, h) => {
            ctx.fillStyle = "#facc15";
            ctx.fillRect(0, 0, w, h);
            ctx.fillStyle = "#0f172a";
            ctx.font = "bold 44px 'Microsoft JhengHei', sans-serif";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText("等 候 線 (距離遮屏 2m ~ 2.5m)", w / 2, h / 2);
        });
        const waitingLineMesh = new THREE.Mesh(
            new THREE.PlaneGeometry(7.2, 0.55),
            new THREE.MeshBasicMaterial({ map: lineTex })
        );
        waitingLineMesh.rotation.x = -Math.PI / 2;
        waitingLineMesh.position.set(0.2, 0.02, -2.1);
        waitingGroup.add(waitingLineMesh);

        // 距離標線虛線 (2m ~ 2.5m)
        const distTex = this.createSignTexture(256, 256, (ctx, w, h) => {
            ctx.clearRect(0, 0, w, h);
            ctx.strokeStyle = "#f97316";
            ctx.lineWidth = 10;
            ctx.setLineDash([20, 14]);
            ctx.beginPath(); ctx.moveTo(w / 2, 10); ctx.lineTo(w / 2, h - 10); ctx.stroke();
            ctx.fillStyle = "#ea580c";
            ctx.font = "bold 38px sans-serif";
            ctx.textAlign = "center";
            ctx.fillText("2m~2.5m", w / 2, h / 2);
        });
        [-1.8, 2.2].forEach(dx => {
            const distPlane = new THREE.Mesh(
                new THREE.PlaneGeometry(1.6, 2.2),
                new THREE.MeshBasicMaterial({ map: distTex, transparent: true })
            );
            distPlane.rotation.x = -Math.PI / 2;
            distPlane.position.set(dx, 0.02, -3.4);
            waitingGroup.add(distPlane);
        });

        const boothClerk = this.createPersonMesh({ shirtColor: 0xf97316 });
        boothClerk.position.set(-1.2, 0, -1.2);
        const boothSup = this.createPersonMesh({ shirtColor: 0xca8a04, hasGlasses: true });
        boothSup.position.set(1.2, 0, 0.2);
        waitingGroup.add(boothClerk, boothSup);

        this.registerInteractiveStation(stations[3], this.pollingGroup, waitingGroup);

        // 5. 圈票處遮屏 (2 座一般遮屏 + 1 座無障礙輪椅遮屏 + 輪椅選舉人示範 + 互動蓋章實境道具)
        const boothsGroup = new THREE.Group();
        const booth1 = this.createVotingBoothMesh(false, false);
        booth1.position.set(-2.6, 0, -5.2);
        const booth2 = this.createVotingBoothMesh(false, true);
        booth2.position.set(0.0, 0, -5.2);
        const booth3Wheelchair = this.createVotingBoothMesh(true, false);
        booth3Wheelchair.position.set(2.8, 0, -5.2);
        boothsGroup.add(booth1, booth2, booth3Wheelchair);

        // 中央圈票處 (booth2) 桌面實境模擬道具：空白選票 / 已蓋「ト」字紅章選票 + 可動態壓印之圈選工具
        this.blankBallotMat = new THREE.MeshStandardMaterial({
            map: this.createSignTexture(256, 360, (ctx, w, h) => {
                ctx.fillStyle = "#fefce8";
                ctx.fillRect(0, 0, w, h);
                ctx.strokeStyle = "#1e293b";
                ctx.lineWidth = 6;
                ctx.strokeRect(10, 10, w - 20, h - 20);
                ctx.fillStyle = "#1e3a8a";
                ctx.fillRect(14, 14, w - 28, 46);
                ctx.fillStyle = "#ffffff";
                ctx.font = "bold 24px 'Microsoft JhengHei', sans-serif";
                ctx.textAlign = "center";
                ctx.fillText("選  舉  票", w / 2, 46);
                const cols = [{ num: "1", name: "快樂鯉魚" }, { num: "2", name: "秋老虎" }, { num: "3", name: "公民神" }];
                const colW = (w - 28) / 3;
                cols.forEach((c, i) => {
                    const x = 14 + i * colW;
                    ctx.strokeStyle = "#334155";
                    ctx.lineWidth = 3;
                    ctx.strokeRect(x, 60, colW, h - 74);
                    ctx.beginPath();
                    ctx.moveTo(x, 155); ctx.lineTo(x + colW, 155);
                    ctx.moveTo(x, 210); ctx.lineTo(x + colW, 210);
                    ctx.stroke();
                    ctx.fillStyle = "#0f172a";
                    ctx.font = "bold 34px 'Microsoft JhengHei', sans-serif";
                    ctx.fillText(c.num, x + colW / 2, 195);
                    ctx.font = "bold 22px 'Microsoft JhengHei', sans-serif";
                    c.name.split("").forEach((ch, ci) => ctx.fillText(ch, x + colW / 2, 240 + ci * 27));
                });
            }),
            roughness: 0.55
        });

        this.stampedBallotMat = new THREE.MeshStandardMaterial({
            map: this.createBallotTexture(0),
            roughness: 0.55
        });

        this.boothDemoBallot = new THREE.Mesh(
            new THREE.PlaneGeometry(0.42, 0.56),
            this.blankBallotMat
        );
        this.boothDemoBallot.rotation.x = -Math.PI / 2;
        this.boothDemoBallot.position.set(-0.04, 1.005, -5.32);
        boothsGroup.add(this.boothDemoBallot);

        // 可移動壓印之紅色中選會圈選工具
        this.boothDemoStamp = new THREE.Group();
        const stampHandle = new THREE.Mesh(
            new THREE.CylinderGeometry(0.022, 0.028, 0.16, 12),
            new THREE.MeshStandardMaterial({ color: 0xe11d48, roughness: 0.35 })
        );
        stampHandle.position.y = 0.09;
        const stampHead = new THREE.Mesh(
            new THREE.CylinderGeometry(0.036, 0.036, 0.025, 16),
            new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.5 })
        );
        stampHead.position.y = 0.012;
        this.boothDemoStamp.add(stampHandle, stampHead);
        this.boothDemoStamp.position.set(0.30, 1.01, -5.36); // 預設停放於右側紅印台旁
        boothsGroup.add(this.boothDemoStamp);

        // 乘坐輪椅之選舉人示範模型
        const wcVoter = this.createPersonMesh({
            shirtColor: 0x10b981,
            inWheelchair: true
        });
        wcVoter.position.set(4.5, 0, -4.5);
        wcVoter.rotation.y = -0.5;
        boothsGroup.add(wcVoter);

        this.registerInteractiveStation(stations[4], this.pollingGroup, boothsGroup);

        // 6. 投票處 (投票匭、投票處管理員、投票處監察員)
        const ballotAreaGroup = new THREE.Group();
        const ballotBox1 = this.createBallotBoxMesh();
        ballotBox1.position.set(6.2, 0, -1.2);
        ballotBox1.rotation.y = -0.35;
        const ballotBox2 = this.createBallotBoxMesh();
        ballotBox2.position.set(6.8, 0, 0.8);
        ballotBox2.rotation.y = -0.45;
        ballotAreaGroup.add(ballotBox1, ballotBox2);

        const boxClerk = this.createPersonMesh({ shirtColor: 0x84cc16, hasGlasses: true });
        boxClerk.position.set(5.2, 0, 1.8);
        boxClerk.rotation.y = -0.5;
        const boxSup = this.createPersonMesh({ shirtColor: 0x0ea5e9 });
        boxSup.position.set(7.6, 0, -2.5);
        boxSup.rotation.y = -0.6;
        ballotAreaGroup.add(boxClerk, boxSup);

        this.registerInteractiveStation(stations[5], this.pollingGroup, ballotAreaGroup);

        // 7. 主任管理員 & 主任監察員
        const chiefsGroup = new THREE.Group();
        const chiefDesk = this.createDeskMesh(2.2, 0.9, 0.78, 0xfbbf24);
        chiefDesk.position.set(0.5, 0, 5.2);
        const chiefAdmin = this.createPersonMesh({ shirtColor: 0x0284c7, pantsColor: 0x0f172a });
        chiefAdmin.position.set(-0.3, 0, 4.4);
        chiefAdmin.rotation.y = Math.PI;
        const chiefSup = this.createPersonMesh({ shirtColor: 0xdb2777, hasGlasses: true });
        chiefSup.position.set(1.3, 0, 4.4);
        chiefSup.rotation.y = Math.PI;
        chiefsGroup.add(chiefDesk, chiefAdmin, chiefSup);

        this.registerInteractiveStation(stations[6], this.pollingGroup, chiefsGroup);

        // 8. 出口處
        const exitGroup = new THREE.Group();
        const exitSignTex = this.createSignTexture(256, 256, (ctx, w, h) => {
            ctx.fillStyle = "#ecfdf5";
            ctx.fillRect(0, 0, w, h);
            ctx.strokeStyle = "#059669";
            ctx.lineWidth = 14;
            ctx.strokeRect(10, 10, w - 20, h - 20);
            ctx.fillStyle = "#059669";
            ctx.font = "bold 44px 'Microsoft JhengHei', sans-serif";
            ctx.textAlign = "center";
            ctx.fillText("投票出口", w / 2, 95);
            ctx.font = "900 68px 'Font Awesome 6 Free'";
            ctx.fillText("\uf063", w / 2, 190);
        });
        const exitBoard = new THREE.Mesh(
            new THREE.BoxGeometry(0.85, 1.1, 0.1),
            new THREE.MeshBasicMaterial({ map: exitSignTex })
        );
        exitBoard.position.set(8.2, 1.1, 6.4);
        exitBoard.rotation.y = -0.35;
        exitGroup.add(exitBoard);

        this.registerInteractiveStation(stations[7], this.pollingGroup, exitGroup);

        // 投票動線地面箭頭與動態模擬選舉人 (依起點與目標座標精確計算方向角，確保全數順向指引入口➔領票➔等候線➔圈票➔投票匭➔出口)
        this.pollingFlowGroup = new THREE.Group();
        this.pollingGroup.add(this.pollingFlowGroup);

        const arrowSegments = [
            { x: -6.5, z: 7.4, tx: -5.4, tz: 5.2 },  // 1. 入口處進入 ➔ 查驗身分證
            { x: -4.6, z: 4.3, tx: -4.4, tz: 1.8 },  // 2. 查驗身分證 ➔ 領票處
            { x: -4.2, z: 1.2, tx: -2.4, tz: -1.0 }, // 3. 領票處 ➔ 往等候線移動
            { x: -2.2, z: -1.2, tx: -0.2, tz: -2.2 },// 4. 進入 2m~2.5m 等候線
            { x: 0.0, z: -3.2, tx: 0.0, tz: -5.2 },  // 5. 等候線 ➔ 進入圈票處遮屏
            { x: 3.0, z: -2.6, tx: 5.6, tz: -0.8 },  // 6. 圈票完成 ➔ 前往投票匭
            { x: 5.5, z: 2.2, tx: 6.4, tz: 5.4 },    // 7. 投票匭投完票 ➔ 前往出口處
            { x: 6.5, z: 5.9, tx: 6.5, tz: 8.5 }     // 8. 由出口處單向離場
        ];

        const arrowTex = this.createSignTexture(128, 128, (ctx, w, h) => {
            ctx.clearRect(0, 0, w, h);
            ctx.fillStyle = "rgba(56, 189, 248, 0.9)";
            ctx.beginPath();
            ctx.moveTo(w / 2, 12);
            ctx.lineTo(w - 18, h / 2 + 10);
            ctx.lineTo(w / 2 + 18, h / 2 + 10);
            ctx.lineTo(w / 2 + 18, h - 12);
            ctx.lineTo(w / 2 - 18, h - 12);
            ctx.lineTo(w / 2 - 18, h / 2 + 10);
            ctx.lineTo(18, h / 2 + 10);
            ctx.closePath();
            ctx.fill();
        });

        arrowSegments.forEach(seg => {
            const arrowMesh = new THREE.Mesh(
                new THREE.PlaneGeometry(0.95, 0.95),
                new THREE.MeshBasicMaterial({ map: arrowTex, transparent: true })
            );
            const dx = seg.tx - seg.x;
            const dz = seg.tz - seg.z;
            // 當 PlaneGeometry 先繞 X 軸旋轉 -PI/2 後，貼圖上方 (+Y) 指向世界座標 (-sin(rotZ), 0, -cos(rotZ))
            arrowMesh.rotation.x = -Math.PI / 2;
            arrowMesh.rotation.z = Math.atan2(-dx, -dz);
            arrowMesh.position.set(seg.x, 0.025, seg.z);
            this.pollingFlowGroup.add(arrowMesh);
        });

        // 動態模擬選舉人 (預設隱藏，啟動動線模擬時沿路徑移動)
        this.simVoter = this.createPersonMesh({ shirtColor: 0xf43f5e, pantsColor: 0x1e293b });
        this.simVoter.position.set(-6.5, 0, 8.2);
        this.simVoter.visible = false;
        this.pollingGroup.add(this.simVoter);
    }

    // 產生高擬真選舉票貼圖（含候選人號次、姓名與中選會紅色「ト」字形圈選印記）
    createBallotTexture(candidateIdx) {
        return this.createSignTexture(256, 360, (ctx, w, h) => {
            // 選舉票淡黃紙張底色（無效票帶微紅警示意象）
            ctx.fillStyle = candidateIdx === 3 ? "#fef2f2" : "#fefce8";
            ctx.fillRect(0, 0, w, h);

            ctx.strokeStyle = "#1e293b";
            ctx.lineWidth = 6;
            ctx.strokeRect(10, 10, w - 20, h - 20);

            // 頂部標題
            ctx.fillStyle = "#1e3a8a";
            ctx.fillRect(14, 14, w - 28, 46);
            ctx.fillStyle = "#ffffff";
            ctx.font = "bold 24px 'Microsoft JhengHei', sans-serif";
            ctx.textAlign = "center";
            ctx.fillText("選  舉  票", w / 2, 46);

            // 三欄候選人格子
            const cols = [
                { num: "1", name: "快樂鯉魚" },
                { num: "2", name: "秋老虎" },
                { num: "3", name: "公民神" }
            ];
            const colW = (w - 28) / 3;
            cols.forEach((c, i) => {
                const x = 14 + i * colW;
                ctx.strokeStyle = "#334155";
                ctx.lineWidth = 3;
                ctx.strokeRect(x, 60, colW, h - 74);

                // 圈選欄格線
                ctx.beginPath();
                ctx.moveTo(x, 155);
                ctx.lineTo(x + colW, 155);
                ctx.moveTo(x, 210);
                ctx.lineTo(x + colW, 210);
                ctx.stroke();

                // 號次
                ctx.fillStyle = "#0f172a";
                ctx.font = "bold 34px 'Microsoft JhengHei', sans-serif";
                ctx.fillText(c.num, x + colW / 2, 195);

                // 直書姓名
                ctx.font = "bold 22px 'Microsoft JhengHei', sans-serif";
                c.name.split("").forEach((ch, ci) => {
                    ctx.fillText(ch, x + colW / 2, 240 + ci * 27);
                });
            });

            // 繪製正宗中選會標準紅色圈選章（紅色正圓＋貫穿圓頂至圓底垂直中線＋圓心向左下 45° 斜線至圓周）
            const drawChop = (cx, cy) => {
                ctx.save();
                const r = 24;
                ctx.strokeStyle = "#dc2626";
                ctx.lineWidth = 5.5;
                ctx.lineCap = "round";
                ctx.beginPath();
                ctx.arc(cx, cy, r, 0, Math.PI * 2);
                ctx.stroke();

                // 貫穿全圓的垂直中線
                ctx.beginPath();
                ctx.moveTo(cx, cy - r);
                ctx.lineTo(cx, cy + r);
                // 圓心往左下 45° 斜撇直達圓周
                ctx.moveTo(cx, cy);
                ctx.lineTo(cx - r * 0.707, cy + r * 0.707);
                ctx.stroke();
                ctx.restore();
            };

            if (candidateIdx >= 0 && candidateIdx <= 2) {
                const cx = 14 + candidateIdx * colW + colW / 2;
                drawChop(cx, 108);
            } else {
                // 無效票：同時圈選兩欄且跨線，清楚呈現爭議無效特徵
                drawChop(14 + colW, 108);
                drawChop(14 + colW * 2, 108);
            }
        });
    }

    // 建構【模式二：開票所之佈置】3D 物件（含可連動檢票、唱票、持紅筆劃正字、整票角色）
    buildCountingScene() {
        this.countingGroup = new THREE.Group();
        this.scene.add(this.countingGroup);

        const stations = HANDBOOK_DATA.countingStations;

        // 預先產生 4 款擬真選舉票材質
        this.ballotMaterials = [0, 1, 2, 3].map(idx => {
            const tex = this.createBallotTexture(idx);
            return new THREE.MeshStandardMaterial({
                map: tex,
                roughness: 0.55,
                side: THREE.DoubleSide
            });
        });

        // 1. 檢票處 (中央投票匭 + 檢票管理員)
        const inspectGroup = new THREE.Group();
        const centerBox = this.createBallotBoxMesh();
        centerBox.position.set(4.5, 0, -0.5);
        const inspectClerk = this.createPersonMesh({ shirtColor: 0x84cc16, hasGlasses: true });
        inspectClerk.position.set(3.2, 0, -0.8);
        inspectClerk.rotation.y = 0.25;
        inspectGroup.add(centerBox, inspectClerk);
        this.registerInteractiveStation(stations[0], this.countingGroup, inspectGroup);

        // 2. 唱票處 (唱票管理員 + 檢票唱票監察員 + 實體高舉選票)
        const callingGroup = new THREE.Group();
        const callerClerk = this.createPersonMesh({ shirtColor: 0xec4899 });
        callerClerk.position.set(1.5, 0, -0.8);

        // 擬真可移動選票（由檢票處抽出 ➔ 唱票處高舉展示 ➔ 傳遞至整票桌）
        this.heldBallot = new THREE.Mesh(
            new THREE.BoxGeometry(0.46, 0.62, 0.018),
            this.ballotMaterials[0]
        );
        this.heldBallot.position.set(1.5, 1.72, -0.32);
        this.heldBallot.castShadow = true;

        const callSup = this.createPersonMesh({ shirtColor: 0x0ea5e9 });
        callSup.position.set(-0.4, 0, -0.5);
        callingGroup.add(callerClerk, this.heldBallot, callSup);
        this.registerInteractiveStation(stations[1], this.countingGroup, callingGroup);

        // 3. 記票處 (後方牆面「正」字選舉記票紙板架 + 持紅筆記票管理員 + 記票監察員)
        const tallyGroup = new THREE.Group();
        this.tallyCanvas = document.createElement("canvas");
        this.tallyCanvas.width = 1280;
        this.tallyCanvas.height = 640;
        this.tallyTexture = new THREE.CanvasTexture(this.tallyCanvas);
        this.tallyTexture.encoding = THREE.sRGBEncoding;
        if (this.renderer) {
            this.tallyTexture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
        }
        this.updateTallyBoardCanvas();

        this.tallyBoardWidth = 7.2;
        this.tallyBoardHeight = 3.5;
        this.tallyBoardPos = new THREE.Vector3(0, 2.75, -6.65);

        const tallyBoard = new THREE.Mesh(
            new THREE.BoxGeometry(this.tallyBoardWidth, this.tallyBoardHeight, 0.16),
            new THREE.MeshBasicMaterial({ map: this.tallyTexture })
        );
        tallyBoard.position.copy(this.tallyBoardPos);
        tallyGroup.add(tallyBoard);

        const tallyClerk = this.createPersonMesh({ shirtColor: 0xf97316 });
        tallyClerk.position.set(2.8, 0, -5.55);
        tallyClerk.rotation.y = Math.PI; // 面向記票紙

        // 為記票員右手裝上醒目的「紅色粗頭記票麥克筆」
        const penGroup = new THREE.Group();
        const penBody = new THREE.Mesh(
            new THREE.CylinderGeometry(0.028, 0.028, 0.34, 10),
            new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.35 })
        );
        penBody.rotation.x = Math.PI / 2;
        const penTip = new THREE.Mesh(
            new THREE.ConeGeometry(0.028, 0.08, 10),
            new THREE.MeshBasicMaterial({ color: 0xff1e42 })
        );
        penTip.rotation.x = Math.PI / 2;
        penTip.position.z = 0.21;
        penGroup.add(penBody, penTip);
        penGroup.position.set(0.04, -0.5, 0.12);
        tallyClerk.userData.rig.rightArmPivot.add(penGroup);

        // 牆面落筆紅光標記（劃記「正」字時沿筆尖同步移動，視覺聚焦驚豔！）
        this.tallyPenTipGlow = new THREE.Mesh(
            new THREE.SphereGeometry(0.095, 16, 16),
            new THREE.MeshBasicMaterial({ color: 0xff2a55, transparent: true, opacity: 0.92 })
        );
        this.tallyPenTipGlow.visible = false;
        this.countingGroup.add(this.tallyPenTipGlow);

        const tallySup = this.createPersonMesh({ shirtColor: 0x8b5cf6, hasGlasses: true });
        tallySup.position.set(-3.3, 0, -5.5);
        tallySup.rotation.y = Math.PI * 0.85;
        tallyGroup.add(tallyClerk, tallySup);
        this.registerInteractiveStation(stations[2], this.countingGroup, tallyGroup);

        // 4. 整票計票處 (左側長桌 + 整票計票員 ×2 + 整票計票監察員 + 分類選票疊)
        const sortingGroup = new THREE.Group();
        const sortDesk1 = this.createDeskMesh(1.8, 1.0, 0.78, 0xe2e8f0);
        sortDesk1.position.set(-4.6, 0, -1.2);
        sortDesk1.rotation.y = 0.35;
        const sortDesk2 = this.createDeskMesh(1.8, 1.0, 0.78, 0xe2e8f0);
        sortDesk2.position.set(-3.9, 0, 0.5);
        sortDesk2.rotation.y = 0.35;
        sortingGroup.add(sortDesk1, sortDesk2);

        // 4 組對應候選人分類選票疊 (每 100 張 1 疊)
        this.sortStacks = [];
        const stackColors = [0x38bdf8, 0xfbbf24, 0x34d399, 0xfb7185];
        const stackCoords = [
            { x: -4.8, z: -1.55 },
            { x: -4.25, z: -1.25 },
            { x: -4.3, z: 0.15 },
            { x: -3.75, z: 0.45 }
        ];
        stackCoords.forEach((sc, i) => {
            const stack = new THREE.Mesh(
                new THREE.BoxGeometry(0.36, 0.14, 0.48),
                new THREE.MeshStandardMaterial({ color: stackColors[i], roughness: 0.65 })
            );
            stack.position.set(sc.x, 0.86, sc.z);
            stack.rotation.y = 0.35;
            sortingGroup.add(stack);
            this.sortStacks.push(stack);
        });

        const sortClerk1 = this.createPersonMesh({ shirtColor: 0xfacc15, isSeated: true });
        sortClerk1.position.set(-5.6, 0, -1.4);
        sortClerk1.rotation.y = 1.2;
        const sortClerk2 = this.createPersonMesh({ shirtColor: 0x4ade80, isSeated: true });
        sortClerk2.position.set(-5.1, 0, 0.2);
        sortClerk2.rotation.y = 1.2;
        const sortSup = this.createPersonMesh({ shirtColor: 0x3b82f6 });
        sortSup.position.set(-4.6, 0, 2.0);
        sortSup.rotation.y = 2.2;
        sortingGroup.add(sortClerk1, sortClerk2, sortSup);
        this.registerInteractiveStation(stations[3], this.countingGroup, sortingGroup);

        // 保存開票演出核心演員參考
        this.countingActors = {
            centerBox,
            inspectClerk,
            callerClerk,
            callSup,
            tallyClerk,
            tallySup,
            sortClerk1,
            sortClerk2,
            penGroup
        };

        // 5. 開票所主任管理員 & 主任監察員
        const countingChiefsGroup = new THREE.Group();
        const cAdmin = this.createPersonMesh({ shirtColor: 0x14b8a6 });
        cAdmin.position.set(1.2, 0, 1.9);
        cAdmin.rotation.y = Math.PI;
        const cSup = this.createPersonMesh({ shirtColor: 0xf472b6, hasGlasses: true });
        cSup.position.set(-1.6, 0, 1.9);
        cSup.rotation.y = Math.PI;
        countingChiefsGroup.add(cAdmin, cSup);
        this.registerInteractiveStation(stations[4], this.countingGroup, countingChiefsGroup);

        // 6. 參觀席與紅絨繩欄杆 & 警衛人員
        const audienceGroup = new THREE.Group();
        const poleMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.7, roughness: 0.2 });
        const ropeMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.5 });

        for (let i = -3; i <= 3; i++) {
            const px = i * 2.1;
            const stanchion = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 1.0, 12), poleMat);
            stanchion.position.set(px, 0.5, 3.6);
            const topBall = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 12), poleMat);
            topBall.position.set(px, 1.05, 3.6);
            audienceGroup.add(stanchion, topBall);

            if (i < 3) {
                const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 2.1, 8), ropeMat);
                rope.rotation.z = Math.PI / 2;
                rope.position.set(px + 1.05, 0.88, 3.6);
                audienceGroup.add(rope);
            }
        }

        // 參觀席民眾與座椅 (6 位參觀民眾)
        const viewerColors = [0xf9a8d4, 0x93c5fd, 0xfde047, 0x86efac, 0xc4b5fd, 0xfdba74];
        for (let i = 0; i < 6; i++) {
            const vx = -5.2 + i * 2.08;
            const viewer = this.createPersonMesh({
                shirtColor: viewerColors[i],
                isSeated: true
            });
            viewer.position.set(vx, 0, 5.2);
            viewer.rotation.y = Math.PI;
            audienceGroup.add(viewer);
        }

        const cPolice = this.createPersonMesh({ shirtColor: 0x1e3a8a, isPolice: true });
        cPolice.position.set(7.4, 0, 4.2);
        audienceGroup.add(cPolice);

        this.registerInteractiveStation(stations[5], this.countingGroup, audienceGroup);
    }

    // 取得單一「正」字 5 劃標準筆順幾何線段（相對於中心 cx, cy 與半徑 r）
    getZhengStrokes(cx, cy, r) {
        return [
            // 第 1 劃：上橫（左 ➔ 右）
            { x1: cx - r * 0.92, y1: cy - r * 0.88, x2: cx + r * 0.92, y2: cy - r * 0.88 },
            // 第 2 劃：中豎（上 ➔ 下）
            { x1: cx, y1: cy - r * 0.88, x2: cx, y2: cy + r * 0.88 },
            // 第 3 劃：右短橫（中 ➔ 右）
            { x1: cx, y1: cy - r * 0.04, x2: cx + r * 0.84, y2: cy - r * 0.04 },
            // 第 4 劃：左短豎（中左 ➔ 下左）
            { x1: cx - r * 0.58, y1: cy - r * 0.22, x2: cx - r * 0.58, y2: cy + r * 0.88 },
            // 第 5 劃：底長橫（左下 ➔ 右下，湊成完整正字）
            { x1: cx - r * 1.05, y1: cy + r * 0.88, x2: cx + r * 1.05, y2: cy + r * 0.88 }
        ];
    }

    // 繪製單一「正」字（支援繪製前 strokesCount 筆，以及最後一筆的動態進度 activeProgress: 0..1）
    drawZhengGlyph(ctx, cx, cy, r, strokesCount, activeProgress = 1, showTip = false) {
        const strokes = this.getZhengStrokes(cx, cy, r);
        ctx.save();
        ctx.lineCap = "round";
        ctx.lineJoin = "round";

        for (let i = 0; i < strokesCount; i++) {
            const s = strokes[i];
            const isActive = i === strokesCount - 1 && activeProgress < 1;
            const p = isActive ? activeProgress : 1;
            const ex = s.x1 + (s.x2 - s.x1) * p;
            const ey = s.y1 + (s.y2 - s.y1) * p;

            ctx.strokeStyle = isActive ? "#ff1e42" : "#dc2626";
            ctx.lineWidth = isActive ? 8.5 : 7;
            ctx.beginPath();
            ctx.moveTo(s.x1, s.y1);
            ctx.lineTo(ex, ey);
            ctx.stroke();

            if (showTip && i === strokesCount - 1) {
                ctx.fillStyle = "rgba(255, 30, 66, 0.32)";
                ctx.beginPath();
                ctx.arc(ex, ey, 14, 0, Math.PI * 2);
                ctx.fill();
                ctx.fillStyle = "#ff1e42";
                ctx.beginPath();
                ctx.arc(ex, ey, 6, 0, Math.PI * 2);
                ctx.fill();
            }
        }
        ctx.restore();
    }

    // 計算指定候選人與票數在 Canvas 與 3D 記票紙牆面上的精準起終點座標
    getStrokeBoardGeometry(candidateIdx, ticketNumber) {
        const w = this.tallyCanvas.width;
        const h = this.tallyCanvas.height;
        const colW = (w - 48) / 4;
        const colX = 24 + candidateIdx * colW;

        const charIndex = Math.floor((ticketNumber - 1) / 5);
        const strokeIndex = (ticketNumber - 1) % 5; // 0..4

        const colsPerCell = 3;
        const gridCol = charIndex % colsPerCell;
        const gridRow = Math.floor(charIndex / colsPerCell);

        const cellPadX = 46;
        const spacingX = (colW - cellPadX * 2) / (colsPerCell - 1);
        const cx = colX + cellPadX + gridCol * spacingX;
        const cy = 228 + gridRow * 88;
        const r = 28;

        const stroke = this.getZhengStrokes(cx, cy, r)[strokeIndex];

        // 轉換 Canvas 座標 (0..w, 0..h) ➔ 3D 世界座標（貼近記票紙正面 z = -6.54）
        const toWorld = (px, py) => {
            const u = px / w - 0.5;
            const v = 0.5 - py / h;
            return new THREE.Vector3(
                this.tallyBoardPos.x + u * this.tallyBoardWidth,
                this.tallyBoardPos.y + v * this.tallyBoardHeight,
                this.tallyBoardPos.z + 0.11
            );
        };

        return {
            cx,
            cy,
            r,
            strokeIndex,
            startWorld: toWorld(stroke.x1, stroke.y1),
            endWorld: toWorld(stroke.x2, stroke.y2)
        };
    }

    // 繪製高解析度「正」字選舉記票紙 Canvas（支援即時一筆一劃描繪與高亮該欄）
    updateTallyBoardCanvas(highlightCandidate = -1, animatingStroke = null) {
        if (!this.tallyCanvas) return;
        const ctx = this.tallyCanvas.getContext("2d");
        const w = this.tallyCanvas.width;
        const h = this.tallyCanvas.height;

        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, w, h);
        ctx.strokeStyle = "#1e293b";
        ctx.lineWidth = 10;
        ctx.strokeRect(14, 14, w - 28, h - 28);

        // 標題列
        ctx.fillStyle = "#1e3a8a";
        ctx.fillRect(24, 24, w - 48, 76);
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 40px 'Noto Sans TC', 'Microsoft JhengHei', sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("選 舉 記 票 紙 （高聲複唱 · 每票劃 1 筆 · 每「正」字 5 票）", w / 2, 76);

        const candidates = [
            { num: "1號", name: "快樂鯉魚", count: this.tallyCounts[0] },
            { num: "2號", name: "秋老虎", count: this.tallyCounts[1] },
            { num: "3號", name: "公民神", count: this.tallyCounts[2] },
            { num: "無效票", name: "認定欄", count: this.tallyCounts[3] }
        ];

        const colW = (w - 48) / candidates.length;
        candidates.forEach((cand, idx) => {
            const x = 24 + idx * colW;
            if (idx === highlightCandidate) {
                ctx.fillStyle = "#fef9c3";
                ctx.fillRect(x, 100, colW, h - 124);
            }
            ctx.strokeStyle = "#334155";
            ctx.lineWidth = 4;
            ctx.strokeRect(x, 100, colW, h - 124);

            // 號次與姓名
            ctx.fillStyle = idx === 3 ? "#dc2626" : "#0f172a";
            ctx.font = "bold 34px 'Noto Sans TC', 'Microsoft JhengHei', sans-serif";
            ctx.fillText(`${cand.num} ${cand.name}`, x + colW / 2, 148);

            ctx.beginPath();
            ctx.moveTo(x, 170);
            ctx.lineTo(x + colW, 170);
            ctx.stroke();

            // 以 3 欄網格工整繪製向量「正」字（最多可清晰呈現 60 票以上）
            const totalToDraw = cand.count;
            const fullZheng = Math.floor(totalToDraw / 5);
            const rem = totalToDraw % 5;
            const totalGlyphs = fullZheng + (rem > 0 ? 1 : 0);

            const colsPerCell = 3;
            const cellPadX = 46;
            const spacingX = (colW - cellPadX * 2) / (colsPerCell - 1);

            for (let g = 0; g < totalGlyphs; g++) {
                const gridCol = g % colsPerCell;
                const gridRow = Math.floor(g / colsPerCell);
                const cx = x + cellPadX + gridCol * spacingX;
                const cy = 228 + gridRow * 88;
                const strokesInThisGlyph = g < fullZheng ? 5 : rem;

                const isLastGlyphOfAnimated =
                    animatingStroke &&
                    animatingStroke.candidateIdx === idx &&
                    g === totalGlyphs - 1;

                this.drawZhengGlyph(
                    ctx,
                    cx,
                    cy,
                    28,
                    strokesInThisGlyph,
                    isLastGlyphOfAnimated ? animatingStroke.progress : 1,
                    isLastGlyphOfAnimated
                );
            }

            // 底部總票數記載
            ctx.fillStyle = "#f1f5f9";
            ctx.fillRect(x + 2, h - 82, colW - 4, 56);
            ctx.fillStyle = idx === 3 ? "#b91c1c" : "#0f172a";
            ctx.font = "bold 32px 'Noto Sans TC', 'Microsoft JhengHei', sans-serif";
            ctx.fillText(`累計 ${cand.count} 票`, x + colW / 2, h - 42);
        });

        if (this.tallyTexture) {
            this.tallyTexture.needsUpdate = true;
        }
    }

    // 切換『投票所佈置』與『開票所佈置』模式
    setMode(mode, animateCamera = true) {
        this.mode = mode;
        this.simulatingFlow = false;
        this.stopCountingSequence();
        if (this.simVoter) this.simVoter.visible = false;

        this.pollingGroup.visible = mode === "polling";
        this.countingGroup.visible = mode === "counting";

        this.rebuildFloatingLabels();

        const firstStation = mode === "polling"
            ? HANDBOOK_DATA.pollingStations[0]
            : HANDBOOK_DATA.countingStations[0];

        if (animateCamera) {
            this.resetCameraOverview();
        }
        this.selectStation(firstStation.id, false);
    }

    // 重建 3D 空間對應之 HTML 懸浮標籤 (全面使用 Font Awesome)
    rebuildFloatingLabels() {
        this.labelsContainer.innerHTML = "";
        this.labelElements.clear();

        const list = this.mode === "polling"
            ? HANDBOOK_DATA.pollingStations
            : HANDBOOK_DATA.countingStations;

        list.forEach(st => {
            const el = document.createElement("button");
            el.className = "hotspot-label";
            el.dataset.id = st.id;
            el.style.setProperty("--badge-color", st.badgeColor);
            el.innerHTML = `
                <span class="hotspot-step">${st.step}</span>
                <i class="${st.icon}"></i>
                <span class="hotspot-text">${st.name}</span>
            `;
            el.addEventListener("click", (e) => {
                e.stopPropagation();
                this.selectStation(st.id, true);
            });
            this.labelsContainer.appendChild(el);
            this.labelElements.set(st.id, el);
        });
    }

    // 選擇指定導覽點並飛越鏡頭
    selectStation(stationId, flyCamera = true) {
        const entry = this.stationGroups.get(stationId);
        if (!entry) return;

        this.selectedId = stationId;

        // 更新標籤選中狀態
        this.labelElements.forEach((el, id) => {
            el.classList.toggle("active", id === stationId);
        });

        // 移動雙層地面高亮光環
        const pos = entry.data.position;
        this.highlightGroup.position.set(pos.x, 0.04, pos.z);
        this.highlightRing.material.color.set(entry.data.badgeColor);
        this.highlightOuterRing.material.color.set(entry.data.badgeColor);
        this.highlightGroup.visible = true;

        // 若點擊站點導覽，先退出第一人稱限制或直接以第一人稱高度走近該站點
        if (flyCamera && window.gsap) {
            if (this.firstPersonMode) {
                const look = entry.data.lookAt;
                const pos = entry.data.position;
                // 在第一人稱模式下點擊站點，平滑步行至該站點前方 2.2m 處並平視目標
                const dx = pos.x - look.x;
                const dz = pos.z - look.z;
                const offsetX = Math.abs(dx) < 0.1 && Math.abs(dz) < 0.1 ? 0 : dx;
                const offsetZ = Math.abs(dx) < 0.1 && Math.abs(dz) < 0.1 ? 2.4 : dz;
                const standX = Math.max(-9.0, Math.min(9.0, pos.x + (offsetX === 0 ? 0 : Math.sign(offsetX) * 1.8)));
                const standZ = Math.max(-6.0, Math.min(8.6, pos.z + (pos.z < -3 ? 2.4 : 2.1)));
                const viewDir = new THREE.Vector3(look.x - standX, 1.5 - 1.65, look.z - standZ).normalize().multiplyScalar(0.15);

                gsap.killTweensOf(this.camera.position);
                gsap.killTweensOf(this.controls.target);
                gsap.to(this.camera.position, { x: standX, y: 1.65, z: standZ, duration: 0.95, ease: "power3.out" });
                gsap.to(this.controls.target, {
                    x: standX + viewDir.x,
                    y: 1.65 + viewDir.y,
                    z: standZ + viewDir.z,
                    duration: 0.95,
                    ease: "power3.out"
                });
            } else {
                const cam = entry.data.cameraPos;
                const look = entry.data.lookAt;
                gsap.killTweensOf(this.camera.position);
                gsap.killTweensOf(this.controls.target);
                gsap.to(this.camera.position, {
                    x: cam.x,
                    y: cam.y,
                    z: cam.z,
                    duration: 1.05,
                    ease: "power3.out"
                });
                gsap.to(this.controls.target, {
                    x: look.x,
                    y: look.y,
                    z: look.z,
                    duration: 1.05,
                    ease: "power3.out"
                });
            }
        }

        if (this.onSelectStation) {
            this.onSelectStation(entry.data);
        }
    }

    // 相機視角預設控制 (全景 / 俯視平面圖 / 第一視角實境導覽)
    resetCameraOverview() {
        this.exitFirstPersonView(false);
        if (!window.gsap) return;
        gsap.killTweensOf(this.camera.position);
        gsap.killTweensOf(this.controls.target);
        gsap.to(this.camera.position, { x: 0, y: 14.5, z: 19.5, duration: 1.05, ease: "power2.out" });
        gsap.to(this.controls.target, { x: 0, y: 1.0, z: 0.5, duration: 1.05, ease: "power2.out" });
    }

    setTopDownView() {
        this.exitFirstPersonView(false);
        if (!window.gsap) return;
        gsap.killTweensOf(this.camera.position);
        gsap.killTweensOf(this.controls.target);
        gsap.to(this.camera.position, { x: 0, y: 24.5, z: 0.8, duration: 1.05, ease: "power2.out" });
        gsap.to(this.controls.target, { x: 0, y: 0, z: 0, duration: 1.05, ease: "power2.out" });
    }

    // 進入 / 退出 第一人稱視角實境導覽（成人視線高度 1.65m，支援 WASD 步行與滑鼠環視）
    toggleFirstPersonView(forceState = null) {
        const next = forceState !== null ? forceState : !this.firstPersonMode;
        if (next === this.firstPersonMode) return this.firstPersonMode;

        if (next) {
            this.firstPersonMode = true;
            this.controls.minDistance = 0.05;
            this.controls.maxDistance = 0.25;
            this.controls.maxPolarAngle = Math.PI * 0.72;
            this.controls.minPolarAngle = Math.PI * 0.28;
            this.controls.enablePan = false;
            this.controls.rotateSpeed = 0.48;

            // 依目前模式設定最具臨場感的初始第一人稱站位
            const startPos = this.mode === "polling"
                ? { x: -6.4, y: 1.65, z: 7.4 }   // 投票所入口處進入視角
                : { x: 0.0, y: 1.65, z: 4.4 };   // 開票所參觀席第一排視角
            const lookTarget = this.mode === "polling"
                ? { x: -5.8, y: 1.55, z: 3.0 }
                : { x: 0.2, y: 1.85, z: -2.5 };

            // 計算與攝影機極近的 OrbitControls 目標點，讓左鍵拖曳自然變成 360° 原地轉頭環視
            const dir = new THREE.Vector3(
                lookTarget.x - startPos.x,
                lookTarget.y - startPos.y,
                lookTarget.z - startPos.z
            ).normalize().multiplyScalar(0.15);

            if (window.gsap) {
                gsap.killTweensOf(this.camera.position);
                gsap.killTweensOf(this.controls.target);
                gsap.to(this.camera.position, {
                    x: startPos.x,
                    y: startPos.y,
                    z: startPos.z,
                    duration: 0.95,
                    ease: "power3.out"
                });
                gsap.to(this.controls.target, {
                    x: startPos.x + dir.x,
                    y: startPos.y + dir.y,
                    z: startPos.z + dir.z,
                    duration: 0.95,
                    ease: "power3.out"
                });
            } else {
                this.camera.position.set(startPos.x, startPos.y, startPos.z);
                this.controls.target.set(startPos.x + dir.x, startPos.y + dir.y, startPos.z + dir.z);
            }
        } else {
            this.exitFirstPersonView(true);
        }

        if (window.onFirstPersonModeChange) {
            window.onFirstPersonModeChange(this.firstPersonMode);
        }
        return this.firstPersonMode;
    }

    exitFirstPersonView(restoreCamera = false) {
        if (!this.firstPersonMode) return;
        this.firstPersonMode = false;
        this.fpvKeys = { w: false, a: false, s: false, d: false };
        this.controls.minDistance = 3.2;
        this.controls.maxDistance = 36;
        this.controls.maxPolarAngle = Math.PI / 2 - 0.04;
        this.controls.minPolarAngle = 0;
        this.controls.enablePan = true;
        this.controls.rotateSpeed = 1.0;

        if (restoreCamera && window.gsap) {
            gsap.killTweensOf(this.camera.position);
            gsap.killTweensOf(this.controls.target);
            gsap.to(this.camera.position, { x: 0, y: 14.5, z: 19.5, duration: 0.95, ease: "power2.out" });
            gsap.to(this.controls.target, { x: 0, y: 1.0, z: 0.5, duration: 0.95, ease: "power2.out" });
        }
        if (window.onFirstPersonModeChange) {
            window.onFirstPersonModeChange(false);
        }
    }

    setFpvKey(key, pressed) {
        if (key in this.fpvKeys) {
            this.fpvKeys[key] = pressed;
        }
    }

    // 切換動線與距離標示顯示
    toggleFlowHelpers() {
        this.showFlowHelpers = !this.showFlowHelpers;
        if (this.pollingFlowGroup) {
            this.pollingFlowGroup.visible = this.showFlowHelpers;
        }
        return this.showFlowHelpers;
    }

    // 切換 3D 懸浮標籤顯示（方便教學截圖或純淨觀賞模型）
    toggleLabelsVisibility() {
        this.labelsVisible = !this.labelsVisible;
        this.labelsContainer.classList.toggle("labels-hidden", !this.labelsVisible);
        return this.labelsVisible;
    }

    // 重置開票記票紙票數
    resetTallyCounts() {
        this.tallyCounts = [0, 0, 0, 0];
        this.updateTallyBoardCanvas(-1);
        return this.tallyCounts;
    }

    // 掀開 / 放下圈票處遮簾展示內部圈選設備 (支援指定狀態或自動切換)
    toggleBoothCurtains(forceState = null) {
        this.curtainsOpen = forceState !== null ? forceState : !this.curtainsOpen;
        this.boothCurtains.forEach(item => {
            if (window.gsap) {
                if (this.curtainsOpen) {
                    // 向上掀開並往兩側拉開展示遮屏內部
                    gsap.to(item.leftPivot.rotation, { x: -Math.PI * 0.45, duration: 0.65, ease: "power2.out" });
                    gsap.to(item.rightPivot.rotation, { x: -Math.PI * 0.45, duration: 0.65, ease: "power2.out" });
                    gsap.to(item.leftPivot.scale, { x: 0.35, duration: 0.65, ease: "power2.out" });
                    gsap.to(item.rightPivot.scale, { x: 0.35, duration: 0.65, ease: "power2.out" });
                    gsap.to(item.leftPivot.position, { x: -item.boothEdgeX, duration: 0.65, ease: "power2.out" });
                    gsap.to(item.rightPivot.position, { x: item.boothEdgeX, duration: 0.65, ease: "power2.out" });
                } else {
                    // 放下遮簾維持秘密圈票狀態
                    gsap.to(item.leftPivot.rotation, { x: 0, duration: 0.6, ease: "power2.inOut" });
                    gsap.to(item.rightPivot.rotation, { x: 0, duration: 0.6, ease: "power2.inOut" });
                    gsap.to(item.leftPivot.scale, { x: 1.0, duration: 0.6, ease: "power2.inOut" });
                    gsap.to(item.rightPivot.scale, { x: 1.0, duration: 0.6, ease: "power2.inOut" });
                    gsap.to(item.leftPivot.position, { x: -item.baseHalfW, duration: 0.6, ease: "power2.inOut" });
                    gsap.to(item.rightPivot.position, { x: item.baseHalfW, duration: 0.6, ease: "power2.inOut" });
                }
            }
        });
        if (window.onCurtainStateChange) {
            window.onCurtainStateChange(this.curtainsOpen);
        }
        return this.curtainsOpen;
    }

    // 切換 3D 場景明暗主題（淺色明亮選務簡報風 vs 深海夜空風）
    setTheme(theme) {
        const isLight = theme === "light";
        this.theme = isLight ? "light" : "dark";
        const bgHex = isLight ? 0xdbe7f3 : 0x0b1222;
        this.scene.background.setHex(bgHex);
        if (this.scene.fog) {
            this.scene.fog.color.setHex(bgHex);
            this.scene.fog.density = isLight ? 0.0085 : 0.0135;
        }
        if (!this.emergencyLightMode) {
            this.ambientLight.intensity = isLight ? 0.52 : 0.38;
            this.hemiLight.intensity = isLight ? 0.70 : 0.52;
            this.mainDirLight.intensity = isLight ? 1.02 : 0.92;
        }
    }

    // 切換停電緊急輔助照明模擬 (平滑光影轉場 + 體積光束)
    toggleEmergencyLighting() {
        this.emergencyLightMode = !this.emergencyLightMode;
        const on = this.emergencyLightMode;
        const dur = 0.75;

        if (window.gsap) {
            gsap.to(this.ambientLight, { intensity: on ? 0.08 : 0.38, duration: dur, ease: "power2.inOut" });
            gsap.to(this.hemiLight, { intensity: on ? 0.12 : 0.52, duration: dur, ease: "power2.inOut" });
            gsap.to(this.mainDirLight, { intensity: on ? 0.08 : 0.92, duration: dur, ease: "power2.inOut" });
            gsap.to(this.fillLight, { intensity: on ? 0.08 : 0.36, duration: dur, ease: "power2.inOut" });
            gsap.to(this.ceilingLight, { intensity: on ? 0.0 : 0.32, duration: dur, ease: "power2.inOut" });
            gsap.to(this.emergencySpot1, { intensity: on ? 2.6 : 0, duration: dur, ease: "power2.out" });
            gsap.to(this.emergencySpot2, { intensity: on ? 2.6 : 0, duration: dur, ease: "power2.out" });
            this.emergencyBeams.forEach(mat => {
                gsap.to(mat, { opacity: on ? 0.13 : 0, duration: dur, ease: "power2.out" });
            });
        } else {
            this.ambientLight.intensity = on ? 0.08 : 0.38;
            this.hemiLight.intensity = on ? 0.12 : 0.52;
            this.mainDirLight.intensity = on ? 0.08 : 0.92;
            this.fillLight.intensity = on ? 0.08 : 0.36;
            this.ceilingLight.intensity = on ? 0.0 : 0.32;
            this.emergencySpot1.intensity = on ? 2.6 : 0;
            this.emergencySpot2.intensity = on ? 2.6 : 0;
            this.emergencyBeams.forEach(mat => { mat.opacity = on ? 0.13 : 0; });
        }

        this.emergencyLampMeshes.forEach(mat => mat.color.setHex(on ? 0xfef08a : 0x475569));
        return this.emergencyLightMode;
    }

    // 聚焦「開票全景黃金視角」（可同時完整觀看檢票 ➔ 唱票 ➔ 記票牆劃正字 ➔ 整票桌）
    focusCountingStage() {
        if (!window.gsap) return;
        gsap.killTweensOf(this.camera.position);
        gsap.killTweensOf(this.controls.target);
        gsap.to(this.camera.position, { x: 0.4, y: 5.4, z: 6.2, duration: 1.0, ease: "power3.out" });
        gsap.to(this.controls.target, { x: 0.2, y: 1.85, z: -2.4, duration: 1.0, ease: "power3.out" });
    }

    // 停止目前進行中的開票四步驟動畫並恢復演員待機姿勢
    stopCountingSequence() {
        this._countingSeqToken = (this._countingSeqToken || 0) + 1;
        if (this.countingTimeline) {
            this.countingTimeline.kill();
            this.countingTimeline = null;
        }
        if (this.countingTimelinePart2) {
            this.countingTimelinePart2.kill();
            this.countingTimelinePart2 = null;
        }
        this.isCountingStepRunning = false;
        if (this.tallyPenTipGlow) this.tallyPenTipGlow.visible = false;
        const a = this.countingActors;
        if (a && a.inspectClerk && a.callerClerk && a.tallyClerk) {
            [a.inspectClerk, a.callerClerk, a.tallyClerk, a.sortClerk1, a.sortClerk2].forEach(actor => {
                if (!actor || !actor.userData.rig) return;
                const rig = actor.userData.rig;
                rig.leftArmPivot.rotation.set(0, 0, 0);
                rig.rightArmPivot.rotation.set(0, 0, 0);
            });
        }
    }

    // 啟動 / 停止 3D 動態流程模擬 (投票人動線 / 開票唱票計票)
    toggleSimulation() {
        this.simulatingFlow = !this.simulatingFlow;
        this.voterSimProgress = 0;
        this.lastVoterStage = -1;
        this.callingTimer = 0;
        if (!this.simulatingFlow) {
            this.stopCountingSequence();
        }
        if (this.mode === "polling" && this.simVoter) {
            this.simVoter.visible = this.simulatingFlow;
        } else if (this.mode === "counting" && this.simulatingFlow) {
            this.focusCountingStage();
            this.triggerSingleCountingStep();
        }
        return this.simulatingFlow;
    }

    // 執行完整「檢票 ➔ 亮票唱票(發聲) ➔ 複唱記票(持紅筆逐筆劃正字) ➔ 整票計票」四步驟演繹
    triggerSingleCountingStep(forcedCandidate = null) {
        if (this.isCountingStepRunning) {
            this.stopCountingSequence();
        }
        const pick = forcedCandidate !== null
            ? forcedCandidate
            : (Math.random() < 0.88 ? Math.floor(Math.random() * 3) : 3);

        this.isCountingStepRunning = true;
        const nextCount = this.tallyCounts[pick] + 1;
        const strokeGeo = this.getStrokeBoardGeometry(pick, nextCount);
        const a = this.countingActors;

        if (!window.gsap || !a || !a.inspectClerk) {
            this.tallyCounts[pick] = nextCount;
            this.updateTallyBoardCanvas(pick);
            this.isCountingStepRunning = false;
            if (window.onCountingCallTick) window.onCountingCallTick(pick, this.tallyCounts);
            return pick;
        }

        // 套用該候選人對應之擬真選舉票貼圖（含紅色ト形圈選章）
        if (this.heldBallot && this.ballotMaterials[pick]) {
            this.heldBallot.material = this.ballotMaterials[pick];
            this.heldBallot.visible = true;
            this.heldBallot.scale.set(1, 1, 1);
        }

        const iRig = a.inspectClerk.userData.rig;
        const cRig = a.callerClerk.userData.rig;
        const tRig = a.tallyClerk.userData.rig;
        const sRig = a.sortClerk1.userData.rig;
        const targetStack = this.sortStacks[pick] || this.sortStacks[0];

        const strokeDriver = { p: 0 };
        const seqToken = (this._countingSeqToken || 0) + 1;
        this._countingSeqToken = seqToken;
        let part2Started = false;

        // 下半場：唯有「唱票男聲唸完」才立刻啟動「記票女聲複誦＋紅筆同步落牆劃記正字 ➔ 整票」
        const startTallyAndSortPhase = () => {
            if (part2Started || this._countingSeqToken !== seqToken) return;
            part2Started = true;

            const tl2 = gsap.timeline({
                onComplete: () => {
                    if (this._countingSeqToken !== seqToken) return;
                    this.isCountingStepRunning = false;
                    this.countingTimelinePart2 = null;
                    if (this.tallyPenTipGlow) this.tallyPenTipGlow.visible = false;
                    if (this.simulatingFlow && this.mode === "counting") {
                        this.callingTimer = 0.55;
                    }
                }
            });
            this.countingTimelinePart2 = tl2;

            // 階段 2：記票員女聲開口複誦的同一毫秒，紅筆落牆邊念邊劃記「正」字！
            tl2.call(() => {
                this.tallyCounts[pick] = nextCount;
                if (this.tallyPenTipGlow) {
                    this.tallyPenTipGlow.position.copy(strokeGeo.startWorld);
                    this.tallyPenTipGlow.visible = true;
                }
                if (window.onCountingStageChange) {
                    window.onCountingStageChange(2, pick, this.tallyCounts, strokeGeo.strokeIndex);
                }
                if (window.onCountingCallTick) {
                    window.onCountingCallTick(pick, this.tallyCounts);
                }
            }, [], 0);

            tl2.to(strokeDriver, {
                p: 1,
                duration: 1.05,
                ease: "power1.inOut",
                onUpdate: () => {
                    this.updateTallyBoardCanvas(pick, { candidateIdx: pick, progress: strokeDriver.p });
                    if (this.tallyPenTipGlow) {
                        this.tallyPenTipGlow.position.lerpVectors(strokeGeo.startWorld, strokeGeo.endWorld, strokeDriver.p);
                    }
                    const dx = strokeGeo.endWorld.x - strokeGeo.startWorld.x;
                    const dy = strokeGeo.endWorld.y - strokeGeo.startWorld.y;
                    tRig.rightArmPivot.rotation.z = -0.15 - dx * strokeDriver.p * 0.55;
                    tRig.rightArmPivot.rotation.x = -1.95 - dy * strokeDriver.p * 0.45;

                    if (window.onCountingStrokeProgress) {
                        window.onCountingStrokeProgress(pick, strokeGeo.strokeIndex, strokeDriver.p, this.tallyCounts[pick]);
                    }
                }
            }, 0);

            tl2.to(tRig.rightArmPivot.rotation, { x: 0, z: 0, duration: 0.28, ease: "power2.out" }, 1.08);
            tl2.call(() => {
                this.updateTallyBoardCanvas(pick, null);
                if (this.tallyPenTipGlow) this.tallyPenTipGlow.visible = false;
            }, [], 1.12);

            // 階段 3：整票計票員接票分類疊放（每 100 張成 1 疊）
            tl2.call(() => {
                if (window.onCountingStageChange) {
                    window.onCountingStageChange(3, pick, this.tallyCounts, strokeGeo.strokeIndex);
                }
            }, [], 1.20);

            tl2.to([cRig.leftArmPivot.rotation, cRig.rightArmPivot.rotation], { x: -0.7, duration: 0.25, ease: "power2.out" }, 1.20);
            tl2.to(this.heldBallot.position, {
                x: targetStack.position.x,
                y: targetStack.position.y + 0.14,
                z: targetStack.position.z,
                duration: 0.45,
                ease: "power2.inOut"
            }, 1.22);
            tl2.to(this.heldBallot.rotation, { x: -Math.PI / 2, y: 0.35, duration: 0.40, ease: "power2.out" }, 1.26);

            if (sRig) {
                tl2.to([sRig.leftArmPivot.rotation, sRig.rightArmPivot.rotation], { x: -0.9, duration: 0.22, yoyo: true, repeat: 1 }, 1.56);
            }
            tl2.to(targetStack.scale, { y: Math.min(2.6, 1 + this.tallyCounts[pick] * 0.03), duration: 0.22, ease: "back.out(2)" }, 1.66);
            tl2.to([cRig.leftArmPivot.rotation, cRig.rightArmPivot.rotation], { x: 0, duration: 0.25, ease: "power2.out" }, 1.70);
        };

        // 上半場：階段 0 檢票 ➔ 階段 1 唱票（男聲唸完才呼叫 startTallyAndSortPhase）
        const tl = gsap.timeline();
        this.countingTimeline = tl;

        tl.call(() => {
            if (window.onCountingStageChange) {
                window.onCountingStageChange(0, pick, this.tallyCounts, strokeGeo.strokeIndex);
            }
        }, [], 0);

        tl.set(this.heldBallot.position, { x: 4.5, y: 1.05, z: -0.5 }, 0);
        tl.set(this.heldBallot.rotation, { x: 0, y: 0, z: 0 }, 0);

        tl.to(a.inspectClerk.rotation, { y: Math.PI * 0.45, duration: 0.20, ease: "power2.out" }, 0);
        tl.to([iRig.leftArmPivot.rotation, iRig.rightArmPivot.rotation], { x: -1.15, duration: 0.22, ease: "power2.out" }, 0.04);
        tl.to(this.heldBallot.position, { x: 4.35, y: 1.78, z: -0.5, duration: 0.28, ease: "back.out(1.2)" }, 0.22);
        tl.to([iRig.leftArmPivot.rotation, iRig.rightArmPivot.rotation], { x: -1.85, duration: 0.26, ease: "power2.out" }, 0.22);
        tl.to(a.inspectClerk.rotation, { y: -Math.PI * 0.42, duration: 0.28, ease: "power2.inOut" }, 0.52);
        tl.to(this.heldBallot.position, { x: 1.5, y: 1.62, z: -0.42, duration: 0.34, ease: "power2.inOut" }, 0.54);
        tl.to([iRig.leftArmPivot.rotation, iRig.rightArmPivot.rotation], { x: 0, duration: 0.28, ease: "power2.out" }, 0.78);

        // 記票員於唱票期間預先移步就位並舉筆備便（尚未落筆劃記！）
        const clerkTargetX = Math.max(-3.1, Math.min(3.1, strokeGeo.startWorld.x + 0.34));
        tl.to(a.tallyClerk.position, { x: clerkTargetX, z: -5.65, duration: 0.45, ease: "power2.inOut" }, 1.10);
        tl.to(a.tallyClerk.rotation, { y: Math.PI, duration: 0.22, ease: "power2.out" }, 1.15);
        tl.to(tRig.rightArmPivot.rotation, { x: -1.95, z: -0.15, duration: 0.22, ease: "power2.out" }, 1.45);

        // 階段 1：唱票員高舉選票面向參觀席左右展示 + 男聲唱票（傳入 onCallerVoiceDone 回呼）
        tl.call(() => {
            if (window.onCountingStageChange) {
                window.onCountingStageChange(1, pick, this.tallyCounts, strokeGeo.strokeIndex, startTallyAndSortPhase);
            } else {
                setTimeout(startTallyAndSortPhase, 1350);
            }
        }, [], 0.95);

        tl.to(a.callerClerk.rotation, { y: 0, duration: 0.18, ease: "power2.out" }, 0.95);
        tl.to([cRig.leftArmPivot.rotation, cRig.rightArmPivot.rotation], { x: -2.25, duration: 0.24, ease: "back.out(1.3)" }, 0.95);
        tl.to(this.heldBallot.position, { x: 1.5, y: 2.08, z: -0.32, duration: 0.24, ease: "back.out(1.3)" }, 0.95);
        tl.to(this.heldBallot.rotation, { y: -0.40, duration: 0.36, ease: "sine.inOut" }, 1.22);
        tl.to(this.heldBallot.rotation, { y: 0.40, duration: 0.42, ease: "sine.inOut" }, 1.58);
        tl.to(this.heldBallot.rotation, { y: 0, duration: 0.20, ease: "sine.out" }, 2.00);

        if (a.callSup && a.callSup.userData.rig) {
            tl.to(a.callSup.userData.rig.head.position, { y: "+=0.04", duration: 0.16, yoyo: true, repeat: 3 }, 1.25);
        }

        return pick;
    }

    bindEvents() {
        window.addEventListener("resize", () => {
            const w = this.container.clientWidth || window.innerWidth;
            const h = this.container.clientHeight || window.innerHeight;
            this.camera.aspect = w / h;
            this.camera.updateProjectionMatrix();
            this.renderer.setSize(w, h);
        });

        const dom = this.renderer.domElement;
        dom.addEventListener("pointerdown", (e) => {
            this.pointerDownPos.set(e.clientX, e.clientY);
        });

        // 3D 空間滑鼠懸停回饋（節流偵測，提升互動直覺與手感）
        dom.addEventListener("pointermove", (e) => {
            const now = performance.now();
            if (now - this._lastHoverCheck < 70) return;
            this._lastHoverCheck = now;

            const rect = dom.getBoundingClientRect();
            this.mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
            this.mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

            this.raycaster.setFromCamera(this.mouse, this.camera);
            const activeMeshes = this.interactables.filter(m => {
                const entry = this.stationGroups.get(m.userData.stationId);
                return entry && entry.mode === this.mode;
            });

            const intersects = this.raycaster.intersectObjects(activeMeshes, true);
            const hitId = intersects.length > 0 ? intersects[0].object.userData.stationId : null;

            if (hitId !== this._hoveredStationId) {
                if (this._hoveredStationId) {
                    const prevEl = this.labelElements.get(this._hoveredStationId);
                    if (prevEl) prevEl.classList.remove("hover-linked");
                }
                this._hoveredStationId = hitId;
                if (hitId) {
                    const nextEl = this.labelElements.get(hitId);
                    if (nextEl) nextEl.classList.add("hover-linked");
                    this.container.style.cursor = "pointer";
                } else {
                    this.container.style.cursor = "";
                }
            }
        });

        dom.addEventListener("pointerup", (e) => {
            const dist = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
            if (dist > 6) return; // 拖曳旋轉不觸發點擊選取

            const rect = dom.getBoundingClientRect();
            this.mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
            this.mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

            this.raycaster.setFromCamera(this.mouse, this.camera);
            const activeMeshes = this.interactables.filter(m => {
                const stId = m.userData.stationId;
                const entry = this.stationGroups.get(stId);
                return entry && entry.mode === this.mode;
            });

            const intersects = this.raycaster.intersectObjects(activeMeshes, true);
            if (intersects.length > 0) {
                const hitId = intersects[0].object.userData.stationId;
                if (hitId) {
                    if (hitId === "voting_booths" && this.selectedId === "voting_booths") {
                        this.toggleBoothCurtains();
                    } else {
                        this.selectStation(hitId, true);
                    }
                }
            }
        });
    }

    updateLabelsProjection() {
        if (!this.labelsVisible) return;
        const width = this.container.clientWidth;
        const height = this.container.clientHeight;
        const list = this.mode === "polling"
            ? HANDBOOK_DATA.pollingStations
            : HANDBOOK_DATA.countingStations;

        list.forEach(st => {
            const el = this.labelElements.get(st.id);
            if (!el) return;

            this._projVec.set(st.position.x, st.position.y + 0.9, st.position.z);
            this._projVec.project(this.camera);

            if (this._projVec.z > 1) {
                el.style.opacity = "0";
                el.style.pointerEvents = "none";
                return;
            }

            const rawX = (this._projVec.x * 0.5 + 0.5) * width;
            const rawY = (-(this._projVec.y * 0.5) + 0.5) * height;
            const halfW = (el.offsetWidth || 120) * 0.5;
            const x = Math.round(Math.max(halfW + 12, Math.min(width - halfW - 12, rawX)));
            const y = Math.round(Math.max(50, Math.min(height - 72, rawY)));
            el.style.opacity = "1";
            el.style.pointerEvents = "auto";
            el.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -100%)`;
        });
    }

    animate() {
        requestAnimationFrame(() => this.animate());

        const delta = Math.min(this.clock.getDelta(), 0.1);
        const elapsed = this.clock.getElapsedTime();

        this.controls.update();

        // 第一人稱視角自由步行控制（WASD 平滑移動＋室內防穿牆邊界保護）
        if (this.firstPersonMode && !(this.simulatingFlow && this.mode === "polling")) {
            const moveF = (this.fpvKeys.w ? 1 : 0) - (this.fpvKeys.s ? 1 : 0);
            const moveR = (this.fpvKeys.d ? 1 : 0) - (this.fpvKeys.a ? 1 : 0);
            if (moveF !== 0 || moveR !== 0) {
                this.camera.getWorldDirection(this._fpvForward);
                this._fpvForward.y = 0;
                if (this._fpvForward.lengthSq() > 0.0001) {
                    this._fpvForward.normalize();
                }
                this._fpvRight.crossVectors(this._fpvForward, this._fpvUp).normalize();

                this._fpvMove.set(0, 0, 0);
                this._fpvMove.addScaledVector(this._fpvForward, moveF);
                this._fpvMove.addScaledVector(this._fpvRight, moveR);
                if (this._fpvMove.lengthSq() > 0) {
                    this._fpvMove.normalize().multiplyScalar(delta * 2.3);
                    const nextX = Math.max(-9.3, Math.min(9.3, this.camera.position.x + this._fpvMove.x));
                    const nextZ = Math.max(-6.2, Math.min(9.6, this.camera.position.z + this._fpvMove.z));
                    const dx = nextX - this.camera.position.x;
                    const dz = nextZ - this.camera.position.z;
                    this.camera.position.x = nextX;
                    this.camera.position.z = nextZ;
                    this.controls.target.x += dx;
                    this.controls.target.z += dz;
                }
            }
        }

        // 雙層科技感高亮光環脈衝與水波擴散動畫
        if (this.highlightGroup.visible) {
            const innerScale = 1 + Math.sin(elapsed * 3.8) * 0.06;
            this.highlightRing.scale.set(innerScale, 1, innerScale);

            const wave = (elapsed * 0.65) % 1;
            const outerScale = 1.0 + wave * 0.55;
            this.highlightOuterRing.scale.set(outerScale, 1, outerScale);
            this.highlightOuterRing.material.opacity = (1 - wave) * 0.55;
        }

        // 3D 角色輕微呼吸律動
        this.animatedCharacters.forEach(item => {
            item.mesh.position.y = item.baseY + Math.sin(elapsed * 2.5 + item.phase) * 0.025;
        });

        // 動態模擬：慢節奏真實投票動線（含停頓領票＋圈票處低頭親手蓋「ト」字圈選章） / 開票唱票
        if (this.simulatingFlow) {
            if (this.mode === "polling" && this.simVoter) {
                const TOTAL_SIM_SEC = 24.0;
                this.voterSimProgress = (this.voterSimProgress + delta) % TOTAL_SIM_SEC;
                const st = this.voterSimProgress;

                // 定義真實步行與停頓分段：[tStart, tEnd, stageIdx, pFrom, pTo, customLook]
                const wp = this._voterWaypoints;
                const boothStand = new THREE.Vector3(0.0, 0, -4.72);
                let pos = new THREE.Vector3();
                let lookTarget = null;
                let stageIdx = 0;
                let isWalking = true;

                const lerpPos = (a, b, f) => {
                    const u = Math.max(0, Math.min(1, f));
                    pos.lerpVectors(a, b, u);
                    lookTarget = b;
                };

                if (st < 2.6) {
                    stageIdx = 0;
                    lerpPos(wp[0], wp[1], st / 2.6);
                } else if (st < 4.6) {
                    // 查驗身分證停頓
                    stageIdx = 1;
                    isWalking = false;
                    pos.copy(wp[1]);
                    lookTarget = new THREE.Vector3(-6.2, 1.5, 6.2);
                } else if (st < 7.2) {
                    stageIdx = 2;
                    lerpPos(wp[1], wp[2], (st - 4.6) / 2.6);
                } else if (st < 9.0) {
                    // 領票處簽章領票停頓
                    stageIdx = 2;
                    isWalking = false;
                    pos.copy(wp[2]);
                    lookTarget = new THREE.Vector3(-6.0, 1.25, 1.2);
                } else if (st < 11.4) {
                    stageIdx = 3;
                    lerpPos(wp[2], wp[3], (st - 9.0) / 2.4);
                } else if (st < 13.0) {
                    // 掀簾走進圈票處站定
                    stageIdx = 4;
                    lerpPos(wp[3], boothStand, (st - 11.4) / 1.6);
                } else if (st < 17.8) {
                    // 圈票處內停留 4.8 秒：低頭看向桌面選票，拿起圈選工具沾紅印泥並蓋下紅色「ト」字章！
                    stageIdx = 5;
                    isWalking = false;
                    pos.copy(boothStand);
                    lookTarget = new THREE.Vector3(-0.02, 1.02, -5.36);

                    if (this.boothDemoStamp && this.boothDemoBallot) {
                        const bt = st - 13.0; // 0..4.8s
                        if (bt < 0.8) {
                            // 空白選票待圈選，工具在印台上方準備
                            this.boothDemoBallot.material = this.blankBallotMat;
                            this.boothDemoStamp.position.set(0.30, 1.01 + (bt / 0.8) * 0.14, -5.36);
                        } else if (bt < 1.6) {
                            // 移動至選票 1 號圈選欄正上方
                            const u = (bt - 0.8) / 0.8;
                            this.boothDemoStamp.position.set(
                                0.30 + (-0.17 - 0.30) * u,
                                1.15,
                                -5.36 + (-5.44 - (-5.36)) * u
                            );
                        } else if (bt < 2.2) {
                            // 穩穩下壓蓋章！
                            const u = (bt - 1.6) / 0.6;
                            this.boothDemoStamp.position.set(-0.17, 1.15 - u * 0.145, -5.44);
                        } else if (bt < 2.9) {
                            // 抬起工具，選票瞬間浮現鮮明紅色「ト」字圈選章！
                            this.boothDemoBallot.material = this.stampedBallotMat;
                            const u = (bt - 2.2) / 0.7;
                            this.boothDemoStamp.position.set(-0.17, 1.005 + u * 0.16, -5.44);
                        } else {
                            // 放回圈選工具並檢視確認圈選完成
                            const u = Math.min(1, (bt - 2.9) / 0.8);
                            this.boothDemoStamp.position.set(
                                -0.17 + (0.30 - (-0.17)) * u,
                                1.165 - u * 0.155,
                                -5.44 + (-5.36 - (-5.44)) * u
                            );
                        }
                    }
                } else if (st < 20.6) {
                    // 走出圈票處走向投票匭
                    stageIdx = 6;
                    lerpPos(boothStand, wp[5], (st - 17.8) / 2.8);
                } else if (st < 21.8) {
                    // 投票匭前停頓投下選票
                    stageIdx = 6;
                    isWalking = false;
                    pos.copy(wp[5]);
                    lookTarget = new THREE.Vector3(6.2, 1.25, -1.0);
                } else {
                    // 依單向出口緩步離場
                    stageIdx = 7;
                    lerpPos(wp[5], wp[6], (st - 21.8) / 2.2);
                    if (this.boothDemoBallot) {
                        this.boothDemoBallot.material = this.blankBallotMat;
                    }
                }

                this.simVoter.position.copy(pos);
                if (lookTarget) {
                    this.simVoter.lookAt(lookTarget.x, this.simVoter.position.y, lookTarget.z);
                }

                // 若處於第一人稱視角＋模擬投票動線，攝影機化身選舉人雙眼慢步實境體驗（進圈票處自動低頭看蓋章！）
                if (this.firstPersonMode) {
                    this.simVoter.visible = false;
                    const bob = isWalking ? Math.sin(elapsed * 5.2) * 0.025 : 0;
                    const eyeY = (stageIdx === 5 ? 1.56 : 1.65) + bob;
                    this.camera.position.set(pos.x, eyeY, pos.z);
                    if (lookTarget) {
                        const targetY = stageIdx === 5 ? lookTarget.y : eyeY - 0.03;
                        this._fpvForward.set(lookTarget.x - pos.x, targetY - eyeY, lookTarget.z - pos.z);
                        if (this._fpvForward.lengthSq() > 0.0001) {
                            this._fpvForward.normalize();
                            this.controls.target.set(
                                pos.x + this._fpvForward.x * 0.16,
                                eyeY + this._fpvForward.y * 0.16,
                                pos.z + this._fpvForward.z * 0.16
                            );
                        }
                    }
                } else {
                    this.simVoter.visible = true;
                }

                // 回報當前模擬選舉人所處階段給介面 HUD
                if (stageIdx !== this.lastVoterStage) {
                    this.lastVoterStage = stageIdx;
                    if (window.onVoterSimStage) {
                        window.onVoterSimStage(stageIdx);
                    }
                }

                // 模擬選舉人進出圈票處時自動掀開與放下遮簾
                const shouldLift = st >= 11.6 && st < 18.6;
                if (shouldLift !== this.curtainsOpen) {
                    this.toggleBoothCurtains(shouldLift);
                }
            } else if (this.mode === "counting") {
                const isSpeaking = ("speechSynthesis" in window) && window.speechSynthesis.speaking;
                if (!this.isCountingStepRunning && !isSpeaking) {
                    this.callingTimer -= delta;
                    if (this.callingTimer <= 0) {
                        this.triggerSingleCountingStep();
                    }
                }
            }
        }

        this.renderer.render(this.scene, this.camera);
        this.updateLabelsProjection();
    }
}
