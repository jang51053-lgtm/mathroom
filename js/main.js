/* Backrooms math escape - game loop, player, entities, HUD.
   Level geometry and tile queries live in level.js; entity silhouettes in
   entities.js. */
(function () {
  'use strict';

  var BR = window.BR;

  // =========================================================================
  // CONFIG
  // =========================================================================
  var KEYS_NEEDED = 3;
  var INTERACT_RADIUS = 2.7;

  var WALK_SPEED = 5.4;
  var SPRINT_MULT = 1.75;
  var WATER_MULT = 0.62;
  var PLAYER_RADIUS = 0.32;
  var STAMINA_MAX = 100;
  var STAMINA_DRAIN = 30;
  var STAMINA_REGEN = 15;
  var STAMINA_RESUME = 25;

  // Tight over-the-shoulder rig - the whole point is feeling boxed in.
  var EYE_HEIGHT = 1.6;          // first-person eye height above the floor
  var PITCH_LIMIT = 1.25;

  var TEACHER_PATROL = 2.3;
  var TEACHER_CHASE_BASE = 4.1;
  var TEACHER_CHASE_STEP = 0.55;
  var TEACHER_CHASE_CAP = 7.4;
  var TEACHER_DETECT = 11;
  var TEACHER_LOSE = 17;

  var LURKER_SPEED = 5.2;
  var LURKER_CATCH = 0.85;
  var LURKER_WAKE_AT = 1;        // keys collected before it starts hunting

  var WATCHER_FEAR_RATE = 7.5;
  var WATCHER_FEAR_DECAY = 16;
  var CATCH_RADIUS = 0.95;

  var HIDE_RADIUS = 2.6;        // how close to a crate's centre you must be
  var HIDE_MAX = 8;             // seconds you can stay inside
  var HIDE_COOLDOWN = 5;
  var HIDE_SPOTTED_DIST = 5.5;  // a chasing teacher this close sees you duck in

  var ASSET_PATHS = {
    player: 'assets/models/player.glb',
    baldi: 'assets/models/baldi.glb',
    book: 'assets/models/book.glb'
  };
  var ASSET_TUNING = {
    player: { scale: 0.6, rotationY: Math.PI, yOffset: 0 },
    baldi: { scale: 0.41, rotationY: Math.PI, yOffset: 0 },
    book: { scale: 1, rotationY: 0, yOffset: 0 }
  };

  document.getElementById('keyNeed').textContent = KEYS_NEEDED;
  document.getElementById('startKeyNeed').textContent = KEYS_NEEDED;

  // =========================================================================
  // AUDIO - everything is synthesised, no sound files to ship
  // =========================================================================
  var actx = null, masterGain = null, droneOsc = null, droneGain = null, droneFilter = null;
  var whineOsc = null, whineGain = null;

  function initAudio() {
    if (actx) return;
    try {
      actx = new (window.AudioContext || window.webkitAudioContext)();
      masterGain = actx.createGain();
      masterGain.gain.value = 0.9;
      masterGain.connect(actx.destination);

      // Room tone: the ever-present fluorescent hum.
      droneOsc = actx.createOscillator();
      droneOsc.type = 'sawtooth';
      droneOsc.frequency.value = 58;
      droneFilter = actx.createBiquadFilter();
      droneFilter.type = 'lowpass';
      droneFilter.frequency.value = 240;
      droneGain = actx.createGain();
      droneGain.gain.value = 0.035;
      droneOsc.connect(droneFilter);
      droneFilter.connect(droneGain);
      droneGain.connect(masterGain);
      droneOsc.start();

      // Tinnitus whine that rises with fear.
      whineOsc = actx.createOscillator();
      whineOsc.type = 'sine';
      whineOsc.frequency.value = 2400;
      whineGain = actx.createGain();
      whineGain.gain.value = 0;
      whineOsc.connect(whineGain);
      whineGain.connect(masterGain);
      whineOsc.start();
    } catch (e) { actx = null; }
  }

  function panNode(pan) {
    if (!actx) return null;
    if (actx.createStereoPanner) {
      var p = actx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, pan || 0));
      return p;
    }
    return null;
  }

  function tone(freq, dur, type, gain, pan) {
    if (!actx) return;
    try {
      var o = actx.createOscillator();
      var g = actx.createGain();
      o.type = type || 'sine';
      o.frequency.value = freq;
      g.gain.value = gain === undefined ? 0.07 : gain;
      o.connect(g);
      var p = panNode(pan);
      if (p) { g.connect(p); p.connect(masterGain); } else { g.connect(masterGain); }
      o.start();
      g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + dur);
      o.stop(actx.currentTime + dur);
    } catch (e) { /* audio is decoration, never fatal */ }
  }

  function noise(dur, gain, pan, filterFreq) {
    if (!actx) return;
    try {
      var frames = Math.floor(actx.sampleRate * dur);
      var buf = actx.createBuffer(1, frames, actx.sampleRate);
      var data = buf.getChannelData(0);
      for (var i = 0; i < frames; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / frames);
      var src = actx.createBufferSource();
      src.buffer = buf;
      var f = actx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = filterFreq || 1200;
      var g = actx.createGain();
      g.gain.value = gain === undefined ? 0.1 : gain;
      src.connect(f); f.connect(g);
      var p = panNode(pan);
      if (p) { g.connect(p); p.connect(masterGain); } else { g.connect(masterGain); }
      src.start();
    } catch (e) { /* ignore */ }
  }

  function heartbeat(intensity) {
    tone(54, 0.16, 'sine', 0.10 + intensity * 0.16);
    setTimeout(function () { tone(44, 0.2, 'sine', 0.07 + intensity * 0.12); }, 165);
  }

  // Where a world point sits left/right of the camera, for panned cues.
  function panFor(x, z) {
    var fwd = new THREE.Vector3();
    camera.getWorldDirection(fwd);
    var right = new THREE.Vector3(-fwd.z, 0, fwd.x).normalize();
    var dx = x - camera.position.x, dz = z - camera.position.z;
    var len = Math.hypot(dx, dz) || 1;
    return Math.max(-1, Math.min(1, (right.x * dx + right.z * dz) / len));
  }

  // =========================================================================
  // THREE SETUP
  // =========================================================================
  var container = document.getElementById('threeContainer');
  var scene = new THREE.Scene();
  var bg = 0x0a0806;
  scene.background = new THREE.Color(bg);
  scene.fog = new THREE.Fog(bg, 2.4, 18);

  var camera = new THREE.PerspectiveCamera(74, 1, 0.05, 90);
  var renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  container.appendChild(renderer.domElement);

  function resize() {
    var w = container.clientWidth || 320;
    var h = container.clientHeight || 240;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
    var sc = document.getElementById('staticCanvas');
    sc.width = Math.floor(w / 3);
    sc.height = Math.floor(h / 3);
  }
  window.addEventListener('resize', resize);

  // Cool, slightly stronger ambient: the school's painted walls need enough
  // bounce to read as colour rather than black, without killing the dark.
  scene.add(new THREE.AmbientLight(0xcfe0dc, 0.21));

  // A small pool of real lights follows the player between ceiling fixtures,
  // so the level can have hundreds of lamps without hundreds of lights.
  var LIGHT_POOL = 7;
  var lightPool = [];
  for (var li = 0; li < LIGHT_POOL; li++) {
    var pl = new THREE.PointLight(0xffffff, 0, 16, 1.4);
    scene.add(pl);
    lightPool.push({ light: pl, fixture: null, phase: Math.random() * 6.28 });
  }

  // A faint glow around you so a flashlight-off room is dark, not black.
  var playerLamp = new THREE.PointLight(0xffe9c4, 0.22, 5);
  playerLamp.position.set(0, 1.7, 0);
  scene.add(playerLamp);

  // Flashlight: a spotlight riding on the camera, aimed where you look.
  scene.add(camera);
  // Softer, wider cone: the old tight beam blew out a white hotspot and left
  // the painted school surfaces unreadable in rooms.
  var FLASH_INTENSITY = 1.7;
  var flashlight = new THREE.SpotLight(0xfff1d2, FLASH_INTENSITY, 26, 0.56, 0.85, 1.1);
  flashlight.position.set(0.18, -0.16, 0.05);
  camera.add(flashlight);
  camera.add(flashlight.target);
  flashlight.target.position.set(0.05, -0.12, -6);
  // Soft fill from the same spot so the lit area doesn't look like a hard disc.
  var flashFill = new THREE.PointLight(0xfff1d2, 0.35, 4.5);
  flashFill.position.set(0, 0, -1.2);
  camera.add(flashFill);
  var flashOn = true;
  var flashFlicker = 0;

  // =========================================================================
  // ASSETS (optional .glb, otherwise procedural placeholders)
  // =========================================================================
  var gltfLoader = (window.THREE && THREE.GLTFLoader) ? new THREE.GLTFLoader() : null;

  function pickClip(clips, patterns) {
    for (var p = 0; p < patterns.length; p++) {
      for (var i = 0; i < clips.length; i++) {
        if (patterns[p].test(clips[i].name)) return clips[i];
      }
    }
    return null;
  }

  // Assets are optional, so remember which ones are absent rather than
  // re-requesting a missing file once per object every time a level loads.
  var missingAssets = {};

  function tryAttachModel(group, url, tuning, animOut) {
    if (!gltfLoader || missingAssets[url]) return;
    tuning = tuning || {};
    gltfLoader.load(url, function (gltf) {
      var model = gltf.scene;
      var s = tuning.scale || 1;
      model.scale.set(s, s, s);
      if (tuning.rotationY) model.rotation.y = tuning.rotationY;
      if (tuning.yOffset) model.position.y = tuning.yOffset;
      while (group.children.length) group.remove(group.children[0]);
      group.add(model);

      var clips = gltf.animations || [];
      if (animOut && clips.length) {
        var mixer = new THREE.AnimationMixer(model);
        var walkClip = pickClip(clips, [/^walk$/i, /walk/i, /run/i]) || clips[0];
        var idleClip = pickClip(clips, [/^idle$/i, /idle/i]);
        var walkAction = mixer.clipAction(walkClip);
        walkAction.play();
        var idleAction = idleClip ? mixer.clipAction(idleClip) : null;
        if (idleAction) {
          idleAction.play();
          walkAction.setEffectiveWeight(0);
          idleAction.setEffectiveWeight(1);
        }
        animOut.mixer = mixer;
        animOut.walkAction = walkAction;
        animOut.idleAction = idleAction;
        animOut.walking = false;
      }
    }, undefined, function () {
      missingAssets[url] = true;   // no asset yet - placeholder stays
    });
  }

  function setWalking(anim, walking) {
    if (!anim || !anim.mixer || !anim.idleAction) return;
    if (anim.walking === walking) return;
    anim.walking = walking;
    anim.walkAction.setEffectiveWeight(walking ? 1 : 0);
    anim.idleAction.setEffectiveWeight(walking ? 0 : 1);
  }

  // =========================================================================
  // ACTORS
  // =========================================================================
  var player = new THREE.Group();
  player.add(BR.createPlayerPlaceholder());
  scene.add(player);
  var playerAnim = {};
  player.visible = false;   // first person - the body is never drawn

  var teacher = new THREE.Group();
  teacher.add(BR.createTeacherPlaceholder());
  scene.add(teacher);
  var teacherAnim = {};

  // Blender characters replace the placeholders once school_chars.glb lands.
  // They are part hierarchies, not skinned clips, so the walk is driven by
  // BR.stepRig each frame instead of an AnimationMixer.
  var playerRig = null, teacherRig = null;

  function attachCharacter(group, which, tuning) {
    var rig = BR.makeRig(which);
    if (!rig) return null;
    while (group.children.length) group.remove(group.children[0]);
    rig.root.rotation.y = tuning && tuning.rotationY ? tuning.rotationY : 0;
    if (tuning && tuning.scale) rig.root.scale.setScalar(tuning.scale);
    group.add(rig.root);
    return rig;
  }

  var lurker = BR.createLurker();
  lurker.visible = false;
  scene.add(lurker);

  var watcher = BR.createWatcher();
  watcher.visible = false;
  scene.add(watcher);

  var levelGroup = null;
  var propGroup = new THREE.Group();
  scene.add(propGroup);
  var booksGroup = new THREE.Group();
  scene.add(booksGroup);

  var level = null;
  var waterMeshes = [];

  // Lighting is off until the player finds a switch; anything that notices
  // them trips the breaker and the school goes dark again.
  var panelGroups = [], roomLit = [], switchesUsed = [];
  var litColor = null, darkColor = null;
  var blackoutFlash = 0;

  // The map is a pickup: no minimap until it is in hand.
  var hasMap = false, mapTaken = false;
  var books = [];
  var exitDoor = null;
  var doorLocked = true;

  // =========================================================================
  // GAME STATE
  // =========================================================================
  var gameState = 'start';   // start | playing | question | gameover | win
  var keyCount = 0;
  var fear = 0;
  var danger = 0;
  var elapsed = 0;

  var curVel = { x: 0, z: 0 };
  var stamina = STAMINA_MAX;
  var canSprint = true;
  var sprintHeld = false;

  var orbitYaw = Math.PI, orbitPitch = 0;   // pitch > 0 looks down
  var bobPhase = 0, bobLevel = 0;
  var camFrac = 1;

  var playerFlow = null;
  var flowTimer = 0;

  var teacherState = 'patrol';
  var teacherPenalty = 0;
  var teacherPatrolField = null;
  var teacherPatrolTarget = null;
  var teacherVel = { x: 0, z: 0 };

  var lurkerActive = false;
  var lurkerVel = { x: 0, z: 0 };
  var lurkerStepTimer = 0;

  var watcherActive = false;
  var watcherTimer = 14;
  var watcherUnseen = 0;
  var watcherStareTimer = 0;

  var heartTimer = 0;
  var stepTimer = 0;
  var bookPingTimer = 0;
  var doorToastCooldown = 0;
  var wrongCount = 0;

  var hidden = false;
  var hideCrate = null;
  var hideTime = 0;
  var hideCooldown = 0;
  var teacherSpotted = false;
  var camGround = 0;
  var BEST_TIME_KEY = 'backrooms_best_time';

  // =========================================================================
  // HUD
  // =========================================================================
  var toastEl = document.getElementById('toast');
  var toastTimer = null;
  function showToast(msg, ms) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('show'); }, ms || 1800);
  }

  var vignetteEl = document.getElementById('vignette');
  var staticCanvas = document.getElementById('staticCanvas');
  var staticCtx = staticCanvas.getContext('2d');
  var zoneLabel = document.getElementById('zoneLabel');
  var minimapEl = document.getElementById('minimap');
  var minimapCtx = minimapEl.getContext('2d');

  /* Only drawn once the map pickup is in hand. It shows the building, the
     exit and the books still unsolved - never the things hunting you, so
     finding the map eases navigation without draining the tension. */
  var minimapDirty = true;
  function drawMinimap() {
    if (!hasMap || !level) return;
    var W = minimapEl.width, H = minimapEl.height;
    var scale = Math.min(W / (BR.GW * BR.TILE), H / (BR.GH * BR.TILE));
    var ctx = minimapCtx;
    ctx.clearRect(0, 0, W, H);

    if (minimapDirty) {
      // the static layer (floors) only needs redrawing when the level changes
      minimapDirty = false;
    }
    ctx.fillStyle = 'rgba(150,190,175,0.30)';
    for (var tz = 0; tz < BR.GH; tz++) {
      for (var tx = 0; tx < BR.GW; tx++) {
        if (!BR.isFloor(level, tx, tz)) continue;
        ctx.fillRect(tx * BR.TILE * scale, tz * BR.TILE * scale,
                     Math.max(1, BR.TILE * scale), Math.max(1, BR.TILE * scale));
      }
    }

    books.forEach(function (b) {
      if (b.solved) return;
      ctx.fillStyle = '#6fa8ff';
      ctx.beginPath();
      ctx.arc(b.mesh.position.x * scale, b.mesh.position.z * scale, 2.6, 0, Math.PI * 2);
      ctx.fill();
    });

    if (exitDoor) {
      ctx.fillStyle = doorLocked ? '#d85a4a' : '#7dff9a';
      ctx.fillRect(exitDoor.position.x * scale - 3, exitDoor.position.z * scale - 3, 6, 6);
    }

    ctx.save();
    ctx.translate(player.position.x * scale, player.position.z * scale);
    ctx.rotate(-orbitYaw);
    ctx.fillStyle = '#ffe28a';
    ctx.beginPath();
    ctx.moveTo(0, -5); ctx.lineTo(3.5, 4); ctx.lineTo(-3.5, 4);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  var staminaFill = document.getElementById('staminaFill');
  var keyCountEl = document.getElementById('keyCount');
  var timerEl = document.getElementById('timerHud');

  function formatTime(seconds) {
    var m = Math.floor(seconds / 60);
    var s = Math.floor(seconds % 60);
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  function readBestTime() {
    try {
      var raw = window.localStorage.getItem(BEST_TIME_KEY);
      return raw === null ? null : parseFloat(raw);
    } catch (e) { return null; }
  }
  function writeBestTime(t) {
    try { window.localStorage.setItem(BEST_TIME_KEY, String(t)); } catch (e) { /* private mode */ }
  }

  // Ramped steeply so low fear is a faint crawl and only the last stretch
  // actually blinds you - a linear ramp made the screen unreadable at 50%.
  function drawStatic(intensity) {
    if (intensity <= 0.02) {
      staticCanvas.style.opacity = 0;
      return;
    }
    staticCanvas.style.opacity = Math.min(0.34, Math.pow(intensity, 1.8) * 0.45);
    var w = staticCanvas.width, h = staticCanvas.height;
    var img = staticCtx.createImageData(w, h);
    var d = img.data;
    var density = 0.18 + intensity * 0.3;
    for (var i = 0; i < d.length; i += 4) {
      if (Math.random() > density) { d[i + 3] = 0; continue; }
      var v = 120 + Math.random() * 135;
      d[i] = d[i + 1] = d[i + 2] = v;
      d[i + 3] = 255;
    }
    staticCtx.putImageData(img, 0, 0);
  }

  // =========================================================================
  // MATH QUESTIONS
  // =========================================================================
  var questionModal = document.getElementById('questionModal');
  var qText = document.getElementById('qText');
  var qChoices = document.getElementById('qChoices');
  var activeBook = null;

  var qFeedback = document.getElementById('qFeedback');
  var qExplain = document.getElementById('qExplain');
  var qOkBtn = document.getElementById('qOkBtn');
  var questionOpenedAt = 0;
  var answerLocked = false;
  var pendingCorrect = false;
  var feedbackTimer = null;

  function tryOpenBook(book) {
    if (hidden) return;
    var d = Math.hypot(player.position.x - book.mesh.position.x, player.position.z - book.mesh.position.z);
    if (d > INTERACT_RADIUS || Math.abs(player.position.y - book.mesh.position.y) > 0.8) {
      showToast('책에 더 가까이 다가가세요'); return;
    }
    activeBook = book;
    var q = BR.genQuestion();
    qText.textContent = q.text;
    qExplain.textContent = q.explain || '';
    qFeedback.hidden = true;
    qChoices.innerHTML = '';
    answerLocked = false;
    questionOpenedAt = performance.now();
    q.choices.forEach(function (choice) {
      var btn = document.createElement('button');
      btn.className = 'qBtn';
      btn.textContent = choice.label;
      btn.dataset.correct = choice.correct ? '1' : '';
      // Touch screens fire the click for the tap that opened this card on
      // whatever button now sits under the finger ("ghost click"), which
      // used to answer the question by itself. Only accept a click whose
      // press started on this very button, after the card is on screen.
      btn.addEventListener('pointerdown', function () {
        if (performance.now() - questionOpenedAt > 250) btn.dataset.armed = '1';
      });
      btn.addEventListener('click', function () {
        if (!btn.dataset.armed || answerLocked) return;
        chooseAnswer(btn, choice.correct);
      });
      qChoices.appendChild(btn);
    });
    questionModal.style.display = 'flex';
    gameState = 'question';
  }

  // Show which answer was right before closing. A wrong pick also shows the
  // worked explanation, and the world pauses while it is on screen so
  // reading it is never what gets you caught.
  function chooseAnswer(btn, correct) {
    answerLocked = true;
    pendingCorrect = correct;
    Array.prototype.forEach.call(qChoices.children, function (b) {
      b.disabled = true;
      if (b.dataset.correct) b.classList.add('right');
    });
    if (!correct) btn.classList.add('wrong');
    qFeedback.hidden = false;
    qFeedback.className = correct ? 'good' : 'bad';
    document.getElementById('qVerdict').textContent = correct ? '정답!' : '아쉬워요! 정답은 초록색이에요';
    qExplain.hidden = correct;
    qOkBtn.hidden = correct;
    gameState = 'feedback';
    if (feedbackTimer) clearTimeout(feedbackTimer);
    if (correct) feedbackTimer = setTimeout(closeQuestion, 750);
  }
  function closeQuestion() {
    if (gameState !== 'feedback') return;
    if (feedbackTimer) { clearTimeout(feedbackTimer); feedbackTimer = null; }
    answerQuestion(pendingCorrect);
  }
  qOkBtn.addEventListener('click', closeQuestion);

  function answerQuestion(correct) {
    questionModal.style.display = 'none';
    gameState = 'playing';
    clock.getDelta();
    if (correct) {
      tone(760, 0.12, 'sine', 0.09);
      setTimeout(function () { tone(1040, 0.16, 'sine', 0.08); }, 110);
      activeBook.solved = true;
      activeBook.mesh.visible = false;
      keyCount++;
      keyCountEl.textContent = keyCount;
      showToast('정답! 열쇠 획득 (' + keyCount + '/' + KEYS_NEEDED + ')');
      if (keyCount >= LURKER_WAKE_AT && !lurkerActive) wakeLurker();
      if (keyCount >= KEYS_NEEDED && doorLocked) unlockDoor();
    } else {
      tone(120, 0.35, 'sawtooth', 0.11);
      wrongCount++;
      teacherPenalty = Math.min(TEACHER_CHASE_CAP - TEACHER_CHASE_BASE, teacherPenalty + TEACHER_CHASE_STEP);
      fear = Math.min(100, fear + 12);
      showToast('오답… 숙직이 더 빨라졌다. 다른 문제에 다시 도전!');
    }
    activeBook = null;
  }

  // =========================================================================
  // LEVEL SETUP
  // =========================================================================
  function clearGroup(group) {
    while (group.children.length) {
      var child = group.children.pop();
      group.remove(child);
      child.traverse && child.traverse(function (o) {
        if (o.geometry && o.geometry.dispose) o.geometry.dispose();
      });
    }
  }

  function setupGame() {
    if (levelGroup) {
      scene.remove(levelGroup);
      levelGroup.traverse(function (o) { if (o.geometry && o.geometry.dispose) o.geometry.dispose(); });
    }
    clearGroup(propGroup);
    clearGroup(booksGroup);

    level = BR.generateLevel();
    var built = BR.buildLevelMeshes(level);
    levelGroup = built.group;
    waterMeshes = built.waterMeshes;
    panelGroups = built.panelGroups || [];
    litColor = built.litColor;
    darkColor = built.darkColor;
    roomLit = level.rooms.map(function () { return false; });
    switchesUsed = level.switches.map(function () { return false; });
    hasMap = false;
    mapTaken = false;
    minimapEl.hidden = true;
    scene.add(levelGroup);

    // Books
    books = [];
    level.bookTiles.forEach(function (t) {
      var c = BR.tileCenter(t.tx, t.tz);
      var mesh = BR.createBook();
      mesh.position.set(c.x, BR.groundAt(level, c.x, c.z), c.z);
      booksGroup.add(mesh);
      tryAttachModel(mesh, ASSET_PATHS.book, ASSET_TUNING.book);
      books.push({ mesh: mesh, solved: false });
    });

    // Exit door
    var ec = BR.tileCenter(level.exitTile.tx, level.exitTile.tz);
    exitDoor = BR.createExitDoor();
    // Pushed flush against the wall behind it, facing back into the room.
    var wdx = BR.DX[level.exitDir], wdz = BR.DZ[level.exitDir];
    var flush = level.exitTile ? BR.TILE / 2 - 0.25 : 0;
    exitDoor.position.set(ec.x + wdx * flush, 0, ec.z + wdz * flush);
    exitDoor.rotation.y = Math.atan2(-wdx, -wdz);
    propGroup.add(exitDoor);
    doorLocked = true;

    // Actors
    var sc = BR.tileCenter(level.spawnTile.tx, level.spawnTile.tz);
    player.position.set(sc.x, BR.groundAt(level, sc.x, sc.z), sc.z);
    camGround = player.position.y;
    hidden = false;
    hideCrate = null;
    hideTime = 0;
    hideCooldown = 0;
    teacherSpotted = false;
    hideOverlay.hidden = true;
    player.rotation.y = 0;
    player.visible = false;          // first person: no body on screen
    curVel = { x: 0, z: 0 };

    var hs = level.hunterSpawns;
    var tc = BR.tileCenter(hs[0].tx, hs[0].tz);
    teacher.position.set(tc.x, BR.groundAt(level, tc.x, tc.z), tc.z);
    teacherVel = { x: 0, z: 0 };
    teacherState = 'patrol';
    teacherPenalty = 0;
    teacherPatrolField = null;
    teacherPatrolTarget = null;

    var lc = BR.tileCenter(hs[1].tx, hs[1].tz);
    lurker.position.set(lc.x, BR.groundAt(level, lc.x, lc.z), lc.z);
    lurker.visible = false;
    lurkerActive = false;
    lurkerVel = { x: 0, z: 0 };

    watcher.visible = false;
    watcherActive = false;
    watcherTimer = 24;
    watcherUnseen = 0;
    watcherStareTimer = 0;

    keyCount = 0;
    keyCountEl.textContent = 0;
    wrongCount = 0;
    fear = 0;
    danger = 0;
    elapsed = 0;
    timerEl.textContent = '0:00';
    stamina = STAMINA_MAX;
    canSprint = true;
    sprintHeld = false;
    orbitYaw = Math.PI;
    orbitPitch = 0;
    bobPhase = 0; bobLevel = 0;
    setFlashlight(true);
    camFrac = 1;
    playerFlow = null;
    flowTimer = 0;

    showToast('책 ' + books.length + '권 중 ' + KEYS_NEEDED + '문제를 풀어라 · 상자 옆에서 숨을 수 있다', 3600);
  }

  function unlockDoor() {
    doorLocked = false;
    exitDoor.userData.panel.material.color.set(0x3fb04a);
    exitDoor.userData.panel.material.emissive.set(0x0f5a1c);
    exitDoor.userData.lamp.color.set(0x7dff9a);
    showToast('탈출문이 열렸다', 2600);
    tone(320, 0.5, 'triangle', 0.09);
  }

  function wakeLurker() {
    lurkerActive = true;
    lurker.visible = true;
    showToast('무언가가… 보고 있지 않을 때만 움직인다', 3400);
    noise(0.8, 0.14, 0, 600);
    blackout('어딘가에서 전원이 내려갔다');
  }

  // =========================================================================
  // HIDING IN CRATES
  // =========================================================================
  var hideBtn = document.getElementById('hideBtn');
  var hideOverlay = document.getElementById('hideOverlay');
  var hideFill = document.getElementById('hideFill');

  function nearestCrate() {
    if (!level || !level.crates) return null;
    if (player.position.y > 0.3) return null;
    var best = null, bestD = HIDE_RADIUS;
    level.crates.forEach(function (cr) {
      var d = Math.hypot(player.position.x - cr.x, player.position.z - cr.z);
      if (d < bestD) { bestD = d; best = cr; }
    });
    return best;
  }

  function enterHide(crate) {
    hidden = true;
    hideCrate = crate;
    hideTime = 0;
    curVel = { x: 0, z: 0 };
    player.visible = false;
    hideOverlay.hidden = false;
    noise(0.25, 0.08, 0, 500);

    var dT = Math.hypot(teacher.position.x - player.position.x, teacher.position.z - player.position.z);
    if (teacherState === 'chase' && dT < HIDE_SPOTTED_DIST &&
        BR.hasLineOfSight(level, teacher.position.x, teacher.position.z, player.position.x, player.position.z)) {
      teacherSpotted = true;
      showToast('숙직이 숨는 걸 봤다!', 2200);
    } else if (teacherState === 'chase') {
      teacherState = 'patrol';
      teacherPatrolField = null;
      showToast('숙직이 당신을 놓쳤다', 2200);
    } else {
      showToast('상자 속에 숨었다 (최대 ' + HIDE_MAX + '초)', 2000);
    }
  }

  function exitHide(msg) {
    if (!hidden) return;
    hidden = false;
    hideCrate = null;
    teacherSpotted = false;
    hideCooldown = HIDE_COOLDOWN;
    hideOverlay.hidden = true;
    noise(0.2, 0.06, 0, 500);
    if (msg) showToast(msg, 1800);
  }

  function toggleHide() {
    if (gameState !== 'playing') return;
    if (hidden) { exitHide(); return; }
    if (hideCooldown > 0) { showToast('숨을 고르는 중… ' + Math.ceil(hideCooldown) + '초'); return; }
    var cr = nearestCrate();
    if (cr) enterHide(cr);
    else showToast('상자 가까이 가야 숨을 수 있다');
  }

  function updateHide(dt) {
    if (hidden) {
      hideTime += dt;
      hideFill.style.width = Math.max(0, 100 - hideTime / HIDE_MAX * 100) + '%';
      if (hideTime >= HIDE_MAX) exitHide('숨이 차서 밖으로 나왔다');
    } else if (hideCooldown > 0) {
      hideCooldown = Math.max(0, hideCooldown - dt);
    }
    var ready = hidden || (hideCooldown <= 0 && nearestCrate());
    hideBtn.classList.toggle('ready', !!ready);
    hideBtn.textContent = hidden ? '나가기' : (hideCooldown > 0 ? Math.ceil(hideCooldown) + '초' : '숨기');
  }

  hideBtn.addEventListener('pointerdown', function (e) { e.preventDefault(); toggleHide(); });

  // =========================================================================
  // FLASHLIGHT
  // =========================================================================
  var lightBtn = document.getElementById('lightBtn');
  function setFlashlight(on) {
    flashOn = on;
    lightBtn.classList.toggle('on', on);
    lightBtn.textContent = on ? '손전등 ON' : '손전등 OFF';
  }
  function toggleFlashlight() {
    if (gameState !== 'playing') return;
    setFlashlight(!flashOn);
    tone(flashOn ? 1900 : 1400, 0.04, 'square', 0.03);   // switch click
  }
  lightBtn.addEventListener('pointerdown', function (e) { e.preventDefault(); toggleFlashlight(); });

  // Close to danger the bulb stutters - you never quite trust it.
  function updateFlashlight(dt) {
    var target = 0;
    if (flashOn) {
      target = FLASH_INTENSITY;
      flashFlicker -= dt;
      if (flashFlicker <= 0 && danger > 0.55 && Math.random() < dt * 4 * danger) flashFlicker = 0.06 + Math.random() * 0.12;
      if (flashFlicker > 0) target *= 0.15;
    }
    flashlight.intensity += (target - flashlight.intensity) * Math.min(1, dt * 25);
    flashFill.intensity = flashlight.intensity * 0.15;
  }

  // =========================================================================
  // INPUT
  // =========================================================================
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function lerpAngle(a, b, t) {
    var d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
    if (d < -Math.PI) d += Math.PI * 2;
    return a + d * t;
  }

  var lookId = null, lastX = 0, lastY = 0;
  var LOOK_SENS = 0.0105;
  var tapId = null, tapStartX = 0, tapStartY = 0, tapStartT = 0, tapDragged = false;

  container.addEventListener('pointerdown', function (e) {
    var rect = container.getBoundingClientRect();
    var lx = e.clientX - rect.left;
    tapId = e.pointerId; tapStartX = e.clientX; tapStartY = e.clientY;
    tapStartT = performance.now(); tapDragged = false;
    if (lx >= rect.width * 0.35 && lookId === null) {
      lookId = e.pointerId; lastX = e.clientX; lastY = e.clientY;
      container.setPointerCapture(e.pointerId);
    }
  });
  container.addEventListener('pointermove', function (e) {
    if (e.pointerId === tapId) {
      if (Math.abs(e.clientX - tapStartX) > 8 || Math.abs(e.clientY - tapStartY) > 8) tapDragged = true;
    }
    if (e.pointerId !== lookId) return;
    var dx = e.clientX - lastX, dy = e.clientY - lastY;
    lastX = e.clientX; lastY = e.clientY;
    orbitYaw -= dx * LOOK_SENS;
    orbitPitch = clamp(orbitPitch + dy * LOOK_SENS, -PITCH_LIMIT, PITCH_LIMIT);
  });
  function endLook(e) {
    if (e.pointerId === lookId) lookId = null;
    if (e.pointerId === tapId) {
      if (!tapDragged && performance.now() - tapStartT < 350) handleTap(e.clientX, e.clientY);
      tapId = null;
    }
  }
  container.addEventListener('pointerup', endLook);
  container.addEventListener('pointercancel', endLook);

  var raycaster = new THREE.Raycaster();
  function handleTap(clientX, clientY) {
    if (gameState !== 'playing' || hidden) return;
    var rect = container.getBoundingClientRect();
    var ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    raycaster.setFromCamera(ndc, camera);
    var hits = raycaster.intersectObjects(booksGroup.children, true);
    if (hits.length) {
      var obj = hits[0].object;
      while (obj && obj.parent !== booksGroup) obj = obj.parent;
      var book = null;
      for (var i = 0; i < books.length; i++) if (books[i].mesh === obj) book = books[i];
      if (book && !book.solved) { tryOpenBook(book); return; }
    }
    interactNearest();
  }

  /* One interact key for everything in reach: the book you are standing at,
     a light switch, or the map lying on a desk. Nearest wins. */
  function interactNearest() {
    var best = null, bestD = INTERACT_RADIUS, kind = null;

    books.forEach(function (b) {
      if (b.solved) return;
      var d = Math.hypot(player.position.x - b.mesh.position.x, player.position.z - b.mesh.position.z);
      if (d < bestD) { bestD = d; best = b; kind = 'book'; }
    });

    (level.switches || []).forEach(function (s, i) {
      var d = Math.hypot(player.position.x - s.x, player.position.z - s.z);
      if (d < bestD) { bestD = d; best = { sw: s, idx: i }; kind = 'switch'; }
    });

    if (level.mapSpot && !mapTaken) {
      var dm = Math.hypot(player.position.x - level.mapSpot.x, player.position.z - level.mapSpot.z);
      if (dm < bestD) { bestD = dm; best = level.mapSpot; kind = 'map'; }
    }

    if (!best) return;
    if (kind === 'book') { tryOpenBook(best); return; }

    if (kind === 'switch') {
      var on = !roomLit[best.sw.roomIdx];
      setRoomLit(best.sw.roomIdx, on);
      switchesUsed[best.idx] = on;
      tone(on ? 900 : 420, 0.07, 'square', 0.05);
      showToast(on ? '불을 켰다' : '불을 껐다', 1200);
      return;
    }

    if (kind === 'map') {
      mapTaken = true;
      hasMap = true;
      minimapEl.hidden = false;
      // the prop is part of the instanced level mesh, so just hide its spot
      level.mapSpot.taken = true;
      tone(760, 0.12, 'sine', 0.07);
      setTimeout(function () { tone(1020, 0.18, 'sine', 0.06); }, 110);
      showToast('학교 배치도를 찾았다 — 미니맵이 열렸다', 3000);
    }
  }

  var joy = document.getElementById('joystick');
  var stick = document.getElementById('stick');
  var joyId = null, joyVec = { x: 0, y: 0 }, joyRect = null;
  joy.addEventListener('pointerdown', function (e) {
    joyId = e.pointerId; joyRect = joy.getBoundingClientRect();
    joy.setPointerCapture(e.pointerId);
    updateJoy(e.clientX, e.clientY);
  });
  joy.addEventListener('pointermove', function (e) { if (e.pointerId === joyId) updateJoy(e.clientX, e.clientY); });
  function updateJoy(x, y) {
    var cx = joyRect.left + joyRect.width / 2, cy = joyRect.top + joyRect.height / 2;
    var dx = x - cx, dy = y - cy, max = joyRect.width / 2;
    var dist = Math.min(Math.hypot(dx, dy), max);
    var ang = Math.atan2(dy, dx);
    var nx = Math.cos(ang) * dist, ny = Math.sin(ang) * dist;
    stick.style.left = (25 + nx * 0.55) + 'px';
    stick.style.top = (25 + ny * 0.55) + 'px';
    var vx = nx / max, vy = ny / max;
    joyVec = Math.hypot(vx, vy) < 0.12 ? { x: 0, y: 0 } : { x: vx, y: vy };
  }
  function endJoy(e) {
    if (e.pointerId !== joyId) return;
    joyId = null; joyVec = { x: 0, y: 0 };
    stick.style.left = '25px'; stick.style.top = '25px';
  }
  joy.addEventListener('pointerup', endJoy);
  joy.addEventListener('pointercancel', endJoy);

  var runBtn = document.getElementById('runBtn');
  runBtn.addEventListener('pointerdown', function (e) { sprintHeld = true; runBtn.classList.add('active'); e.preventDefault(); });
  runBtn.addEventListener('pointerup', function () { sprintHeld = false; runBtn.classList.remove('active'); });
  runBtn.addEventListener('pointercancel', function () { sprintHeld = false; runBtn.classList.remove('active'); });

  var keys = {};
  window.addEventListener('keydown', function (e) {
    keys[e.key.toLowerCase()] = true;
    if (e.key.toLowerCase() === 'e' && gameState === 'playing') interactNearest();
    if ((e.key.toLowerCase() === 'q' || e.key === ' ') && !e.repeat) { e.preventDefault(); toggleHide(); }
    if (e.key.toLowerCase() === 'f' && !e.repeat) toggleFlashlight();
  });
  window.addEventListener('keyup', function (e) { keys[e.key.toLowerCase()] = false; });

  // =========================================================================
  // CAMERA
  // =========================================================================
  function updateCamera(dt) {
    var cp = Math.cos(orbitPitch), sp = Math.sin(orbitPitch);
    if (hidden && hideCrate) {
      // Peeking out through the gap in the crate.
      var hy = 1.15;
      camera.position.set(hideCrate.x, hy, hideCrate.z);
      camera.lookAt(hideCrate.x - Math.sin(orbitYaw) * cp, hy - sp, hideCrate.z - Math.cos(orbitYaw) * cp);
      return;
    }
    camGround += (player.position.y - camGround) * Math.min(1, dt * 10);

    // Head bob scales with walking speed so standing still is perfectly calm.
    var speed = Math.hypot(curVel.x, curVel.z);
    bobPhase += dt * speed * 1.9;
    var bobAmt = Math.min(1, speed / WALK_SPEED) * 0.05;
    bobLevel += (bobAmt - bobLevel) * Math.min(1, dt * 8);

    var zoneSpec = BR.ZONES[BR.zoneAtWorld(level, player.position.x, player.position.z)];
    var eyeY = Math.min(camGround + EYE_HEIGHT + Math.sin(bobPhase * 2) * bobLevel, zoneSpec.height - 0.25);
    var eyeX = player.position.x + Math.cos(orbitYaw) * Math.sin(bobPhase) * bobLevel * 0.6;
    var eyeZ = player.position.z - Math.sin(orbitYaw) * Math.sin(bobPhase) * bobLevel * 0.6;

    camera.position.set(eyeX, eyeY, eyeZ);
    camera.lookAt(eyeX - Math.sin(orbitYaw) * cp, eyeY - sp, eyeZ - Math.cos(orbitYaw) * cp);
  }

  // =========================================================================
  // LIGHTING / ATMOSPHERE
  // =========================================================================
  // Flip one room's circuit. Panels carry per-instance colour, so this is a
  // colour write rather than a rebuild.
  function setRoomLit(idx, on) {
    if (idx < 0 || idx >= roomLit.length || roomLit[idx] === on) return;
    roomLit[idx] = on;
    var col = on ? litColor : darkColor;
    panelGroups.forEach(function (pg) {
      var dirty = false;
      for (var i = 0; i < pg.rooms.length; i++) {
        if (pg.rooms[i] !== idx) continue;
        pg.mesh.setColorAt(i, col);
        dirty = true;
      }
      if (dirty && pg.mesh.instanceColor) pg.mesh.instanceColor.needsUpdate = true;
    });
  }

  // Something noticed you: every light you switched on dies at once.
  function blackout(reason) {
    var anyOn = false;
    for (var i = 0; i < roomLit.length; i++) if (roomLit[i]) anyOn = true;
    if (!anyOn) return;
    for (var j = 0; j < roomLit.length; j++) setRoomLit(j, false);
    for (var s = 0; s < switchesUsed.length; s++) switchesUsed[s] = false;
    blackoutFlash = 1;
    showToast(reason || '불이 전부 꺼졌다', 2400);
    noise(0.9, 0.22, 0, 500);
    tone(64, 0.9, 'sawtooth', 0.11);
  }

  var lightRefreshTimer = 0;
  function updateLights(dt) {
    lightRefreshTimer -= dt;
    if (lightRefreshTimer <= 0) {
      lightRefreshTimer = 0.18;
      var near = [];
      for (var i = 0; i < level.fixtures.length; i++) {
        var f = level.fixtures[i];
        // Only rooms whose switch you found are actually powered.
        if (!roomLit[f.roomIdx]) continue;
        var d2 = (f.x - player.position.x) * (f.x - player.position.x) +
                 (f.z - player.position.z) * (f.z - player.position.z);
        if (d2 < 650) near.push({ f: f, d2: d2 });
      }
      near.sort(function (a, b) { return a.d2 - b.d2; });
      for (var p = 0; p < lightPool.length; p++) {
        lightPool[p].fixture = p < near.length ? near[p].f : null;
      }
    }

    for (var k = 0; k < lightPool.length; k++) {
      var slot = lightPool[k];
      if (!slot.fixture) { slot.light.intensity *= 0.9; continue; }
      var fx = slot.fixture;
      slot.light.position.set(fx.x, fx.y, fx.z);
      slot.light.color.setHex(fx.color);
      slot.phase += dt * (3 + fx.flicker * 40);
      var flick = 1;
      if (Math.random() < fx.flicker * (0.5 + danger)) flick = 0.25;
      else flick = 0.92 + Math.sin(slot.phase) * 0.08;
      var target = fx.intensity * flick;
      slot.light.intensity += (target - slot.light.intensity) * Math.min(1, dt * 12);
      slot.light.distance = 15;
    }

    playerLamp.position.set(player.position.x, player.position.y + 1.75, player.position.z);
  }

  var fogColor = new THREE.Color(bg);
  function updateAtmosphere(dt) {
    var zoneSpec = BR.ZONES[BR.zoneAtWorld(level, player.position.x, player.position.z)];
    fogColor.lerp(new THREE.Color(zoneSpec.fog), Math.min(1, dt * 1.6));
    scene.fog.color.copy(fogColor);
    scene.background.copy(fogColor);
    scene.fog.near += (zoneSpec.fogNear - scene.fog.near) * Math.min(1, dt * 1.6);
    // Fear tightens the fog in on the player.
    var fearPull = 1 - (fear / 100) * 0.45;
    scene.fog.far += (zoneSpec.fogFar * fearPull - scene.fog.far) * Math.min(1, dt * 1.6);

    if (zoneLabel.dataset.zone !== zoneSpec.key) {
      zoneLabel.dataset.zone = zoneSpec.key;
      zoneLabel.textContent = zoneSpec.name;
      zoneLabel.classList.remove('show');
      void zoneLabel.offsetWidth;
      zoneLabel.classList.add('show');
      if (droneFilter) droneFilter.frequency.value = 160 + zoneSpec.height * 40;
    }

    waterMeshes.forEach(function (w) {
      w.tex.offset.x += dt * 0.012;
      w.tex.offset.y += dt * 0.008;
    });

    books.forEach(function (b, i) {
      if (b.solved) return;
      b.mesh.rotation.y += dt * 0.7;
      var body = b.mesh.userData.body;
      if (body) body.position.y = 0.78 + Math.sin(elapsed * 1.7 + i) * 0.09;
      var halo = b.mesh.userData.halo;
      if (halo) halo.intensity = 0.7 + Math.sin(elapsed * 3 + i) * 0.25;
    });
  }

  // =========================================================================
  // ENTITY AI
  // =========================================================================
  function steer(obj, vel, targetX, targetZ, speed, dt, faceMove) {
    var dx = targetX - obj.position.x, dz = targetZ - obj.position.z;
    var dist = Math.hypot(dx, dz);
    if (dist < 0.001) return 0;
    var vx = (dx / dist) * speed, vz = (dz / dist) * speed;
    vel.x += (vx - vel.x) * Math.min(1, dt * 9);
    vel.z += (vz - vel.z) * Math.min(1, dt * 9);
    obj.position.x += vel.x * dt;
    obj.position.z += vel.z * dt;
    if (faceMove !== false) {
      var ang = Math.atan2(-vel.x, -vel.z);
      obj.rotation.y = lerpAngle(obj.rotation.y, ang, 0.18);
    }
    return Math.hypot(vel.x, vel.z);
  }

  function followFlow(obj, vel, field, speed, dt) {
    var t = BR.tileOf(obj.position.x, obj.position.z);
    var next = BR.flowStep(level, field, t.tx, t.tz);
    var target;
    if (!next) {
      target = { x: player.position.x, z: player.position.z };
    } else {
      var c = BR.tileCenter(next.tx, next.tz);
      target = { x: c.x, z: c.z };
    }
    return steer(obj, vel, target.x, target.z, speed, dt);
  }

  // Is this object inside the player's view cone with a clear line to it?
  function isObserved(obj, maxDist, cone) {
    var dx = obj.position.x - camera.position.x;
    var dz = obj.position.z - camera.position.z;
    var d = Math.hypot(dx, dz);
    if (d > maxDist) return false;
    var fwd = new THREE.Vector3();
    camera.getWorldDirection(fwd);
    var flen = Math.hypot(fwd.x, fwd.z) || 1;
    var dot = (fwd.x * dx + fwd.z * dz) / (flen * (d || 1));
    if (dot < cone) return false;
    return BR.hasLineOfSight(level, camera.position.x, camera.position.z, obj.position.x, obj.position.z);
  }

  function updateTeacher(dt) {
    var dx = teacher.position.x - player.position.x;
    var dz = teacher.position.z - player.position.z;
    var distToPlayer = Math.hypot(dx, dz);

    if (teacherState === 'patrol') {
      if (!hidden && distToPlayer < TEACHER_DETECT &&
          BR.hasLineOfSight(level, teacher.position.x, teacher.position.z, player.position.x, player.position.z)) {
        teacherState = 'chase';
        showToast('숙직이 당신을 발견했다!');
        blackout('숙직이 두꺼비집을 내렸다');
        tone(240, 0.3, 'square', 0.1, panFor(teacher.position.x, teacher.position.z));
      }
    } else if (distToPlayer > TEACHER_LOSE) {
      teacherState = 'patrol';
      teacherPatrolField = null;
      showToast('숙직을 따돌렸다');
    }

    var moved;
    if (teacherState === 'chase' && playerFlow) {
      moved = followFlow(teacher, teacherVel, playerFlow,
        Math.min(TEACHER_CHASE_CAP, TEACHER_CHASE_BASE + teacherPenalty), dt);
    } else {
      if (!teacherPatrolField || !teacherPatrolTarget ||
          Math.hypot(teacher.position.x - teacherPatrolTarget.x, teacher.position.z - teacherPatrolTarget.z) < 1.2) {
        var spot = level.reachable[Math.floor(Math.random() * level.reachable.length)];
        teacherPatrolField = BR.flowField(level, spot.tx, spot.tz);
        var c = BR.tileCenter(spot.tx, spot.tz);
        teacherPatrolTarget = { x: c.x, z: c.z };
      }
      moved = followFlow(teacher, teacherVel, teacherPatrolField, TEACHER_PATROL, dt);
    }

    teacher.position.y = BR.groundAt(level, teacher.position.x, teacher.position.z);
    if (teacherRig) BR.stepRig(teacherRig, moved, dt);
    else {
      setWalking(teacherAnim, moved > 0.25);
      if (teacherAnim.mixer) teacherAnim.mixer.update(dt);
    }

    if (distToPlayer < CATCH_RADIUS && Math.abs(teacher.position.y - player.position.y) < 1) {
      if (!hidden) endGame('gameover', '숙직에게 붙잡혔다');
      else if (teacherSpotted) endGame('gameover', '숨는 모습을 들켜 붙잡혔다');
    }
  }

  function updateLurker(dt) {
    if (!lurkerActive) return;
    if (hidden) {
      // It lost your trail - it just stands there, waiting.
      lurkerVel.x *= 0.5; lurkerVel.z *= 0.5;
      return;
    }
    var observed = isObserved(lurker, 34, 0.35);

    if (observed) {
      // Frozen while watched - it only twitches.
      lurkerVel.x *= 0.1; lurkerVel.z *= 0.1;
      lurker.userData.limbs.forEach(function (limb, i) {
        limb.rotation.x += Math.sin(elapsed * 11 + i) * 0.004;
      });
      var faceAng = Math.atan2(-(player.position.x - lurker.position.x), -(player.position.z - lurker.position.z));
      lurker.rotation.y = lerpAngle(lurker.rotation.y, faceAng, 0.08);
    } else if (playerFlow) {
      var moved = followFlow(lurker, lurkerVel, playerFlow, LURKER_SPEED, dt);
      lurker.userData.limbs.forEach(function (limb, i) {
        limb.rotation.x = Math.sin(elapsed * 9 + i * 1.6) * 0.5;
      });
      lurkerStepTimer -= dt;
      if (lurkerStepTimer <= 0 && moved > 0.5) {
        lurkerStepTimer = 0.22;
        var d = Math.hypot(lurker.position.x - player.position.x, lurker.position.z - player.position.z);
        if (d < 26) {
          noise(0.07, Math.max(0.02, 0.16 - d * 0.005), panFor(lurker.position.x, lurker.position.z), 2600);
        }
      }
    }

    lurker.position.y = BR.groundAt(level, lurker.position.x, lurker.position.z);
    var dist = Math.hypot(lurker.position.x - player.position.x, lurker.position.z - player.position.z);
    if (dist < LURKER_CATCH && Math.abs(lurker.position.y - player.position.y) < 1) endGame('gameover', '보지 않은 사이, 그것이 닿았다');
  }

  function spawnWatcher() {
    var candidates = level.reachable.filter(function (t) {
      var c = BR.tileCenter(t.tx, t.tz);
      var d = Math.hypot(c.x - player.position.x, c.z - player.position.z);
      if (d < 11 || d > 26) return false;
      var zoneSpec = BR.ZONES[BR.zoneAt(level, t.tx, t.tz)];
      if (zoneSpec.height < 3.6) return false;
      return BR.hasLineOfSight(level, c.x, c.z, player.position.x, player.position.z);
    });
    if (!candidates.length) { watcherTimer = 6; return; }
    var pick = candidates[Math.floor(Math.random() * candidates.length)];
    var c2 = BR.tileCenter(pick.tx, pick.tz);
    watcher.position.set(c2.x, BR.groundAt(level, c2.x, c2.z), c2.z);
    watcher.visible = true;
    watcherActive = true;
    watcherUnseen = 0;
    watcherStareTimer = 0;
    noise(1.1, 0.07, panFor(c2.x, c2.z), 400);
  }

  function updateWatcher(dt) {
    if (!watcherActive) {
      watcherTimer -= dt;
      if (watcherTimer <= 0) spawnWatcher();
      return;
    }

    var faceAng = Math.atan2(-(player.position.x - watcher.position.x), -(player.position.z - watcher.position.z));
    watcher.rotation.y = lerpAngle(watcher.rotation.y, faceAng, 0.12);

    var seen = isObserved(watcher, 40, 0.72);
    var dist = Math.hypot(watcher.position.x - player.position.x, watcher.position.z - player.position.z);

    if (seen) {
      watcherUnseen = 0;
      fear = Math.min(100, fear + WATCHER_FEAR_RATE * dt * (1 + (26 - Math.min(dist, 26)) / 40));
      watcherStareTimer += dt;
      // Keep staring and it closes the gap in sudden steps - but it always
      // keeps its distance, looming rather than filling the screen.
      if (watcherStareTimer > 3.6 && dist > 10) {
        watcherStareTimer = 0;
        var t = BR.tileOf(watcher.position.x, watcher.position.z);
        var pt = BR.tileOf(player.position.x, player.position.z);
        var field = BR.flowField(level, pt.tx, pt.tz);
        var step = BR.flowStep(level, field, t.tx, t.tz);
        for (var s = 0; s < 2 && step; s++) {
          t = step;
          step = BR.flowStep(level, field, t.tx, t.tz);
        }
        var c = BR.tileCenter(t.tx, t.tz);
        if (Math.hypot(c.x - player.position.x, c.z - player.position.z) > 7) {
          watcher.position.set(c.x, BR.groundAt(level, c.x, c.z), c.z);
          noise(0.25, 0.14, panFor(c.x, c.z), 900);
        }
      }
      // Walk right up to it and it simply is not there any more.
      if (dist < 4) {
        watcher.visible = false;
        watcherActive = false;
        watcherTimer = 20 + Math.random() * 16;
        fear = Math.min(100, fear + 16);
        noise(0.5, 0.2, 0, 1800);
        tone(150, 0.4, 'sawtooth', 0.12);
      }
    } else {
      watcherUnseen += dt;
      if (watcherUnseen > 3.5) {
        watcher.visible = false;
        watcherActive = false;
        watcherTimer = 14 + Math.random() * 16;
      }
    }

    if (watcher.userData.glow) {
      watcher.userData.glow.intensity = 0.35 + (fear / 100) * 0.8;
    }

    if (fear >= 100) endGame('gameover', '너무 오래 바라보았다');
  }

  // =========================================================================
  // GAME FLOW
  // =========================================================================
  function endGame(state, reason) {
    if (gameState !== 'playing' && gameState !== 'question') return;
    gameState = state;
    questionModal.style.display = 'none';
    // Overlays freeze at whatever they were showing, so wipe them by hand.
    staticCanvas.style.opacity = 0;
    vignetteEl.style.opacity = 0.55;
    vignetteEl.classList.remove('alarm');
    fear = 0;
    hidden = false;
    hideOverlay.hidden = true;
    if (state === 'gameover') {
      document.getElementById('gameOverReason').textContent = reason;
      document.getElementById('gameOverScreen').hidden = false;
      tone(90, 0.8, 'sawtooth', 0.14);
      noise(1.2, 0.18, 0, 500);
    } else {
      var best = readBestTime();
      var isRecord = best === null || elapsed < best;
      if (isRecord) writeBestTime(elapsed);

      document.getElementById('winTime').textContent = formatTime(elapsed);
      document.getElementById('winSolved').textContent = keyCount + ' / ' + books.length;
      document.getElementById('winWrong').textContent = wrongCount + '회';
      document.getElementById('winBest').textContent = isRecord
        ? '신기록!'
        : formatTime(best);
      document.getElementById('winBest').classList.toggle('record', isRecord);

      document.getElementById('winScreen').hidden = false;
      tone(520, 0.14, 'sine', 0.09);
      setTimeout(function () { tone(680, 0.14, 'sine', 0.09); }, 140);
      setTimeout(function () { tone(880, 0.35, 'sine', 0.09); }, 290);
    }
    if (whineGain) whineGain.gain.value = 0;
  }

  function startRound() {
    initAudio();
    if (actx && actx.state === 'suspended') actx.resume();
    document.getElementById('startScreen').hidden = true;
    document.getElementById('gameOverScreen').hidden = true;
    document.getElementById('winScreen').hidden = true;
    setupGame();
    resize();
    gameState = 'playing';
  }

  var startBtn = document.getElementById('startBtn');
  startBtn.addEventListener('click', startRound);
  document.getElementById('retryBtn').addEventListener('click', startRound);
  document.getElementById('againBtn').addEventListener('click', startRound);

  // The Blender school kit dresses every surface. It is small, but hold the
  // start button until it lands so the first level is never built from the
  // fallback textures.
  (function loadSchoolAssets() {
    var label = startBtn.textContent;
    var pending = 2;
    startBtn.disabled = true;
    startBtn.textContent = '학교 불러오는 중…';
    function settle() {
      if (--pending > 0) return;
      startBtn.disabled = false;
      startBtn.textContent = label;
    }
    BR.loadKit('assets/models/school_kit.glb?v=13', function (ok, info) {
      if (!ok) console.warn('school kit unavailable, using fallback surfaces', info);
      settle();
    });
    BR.loadChars('assets/models/school_chars.glb?v=13', function (ok, info) {
      if (ok) {
        // Authored at true scale in Blender, unlike the old asset-pack models
        // the ASSET_TUNING numbers were fitted to.
        playerRig = attachCharacter(player, 'student', { scale: 1, rotationY: Math.PI });
        teacherRig = attachCharacter(teacher, 'duty', { scale: 1, rotationY: Math.PI });
      } else {
        console.warn('school characters unavailable, using placeholders', info);
      }
      settle();
    });
  })();

  // =========================================================================
  // PLAYER
  // =========================================================================
  function updatePlayer(dt) {
    var moveX = joyVec.x, moveZ = joyVec.y;
    if (keys['w'] || keys['arrowup']) moveZ -= 1;
    if (keys['s'] || keys['arrowdown']) moveZ += 1;
    if (keys['a'] || keys['arrowleft']) moveX -= 1;
    if (keys['d'] || keys['arrowright']) moveX += 1;
    var mag = Math.hypot(moveX, moveZ);
    if (mag > 1) { moveX /= mag; moveZ /= mag; }

    var wantsSprint = (sprintHeld || keys['shift']) && canSprint && mag > 0.05;
    if (wantsSprint) {
      stamina = Math.max(0, stamina - STAMINA_DRAIN * dt);
      if (stamina <= 0) canSprint = false;
    } else {
      stamina = Math.min(STAMINA_MAX, stamina + STAMINA_REGEN * dt);
      if (!canSprint && stamina >= STAMINA_RESUME) canSprint = true;
    }
    staminaFill.style.width = (stamina / STAMINA_MAX * 100) + '%';
    staminaFill.classList.toggle('low', stamina < STAMINA_RESUME);

    var inWater = BR.waterAtWorld(level, player.position.x, player.position.z);
    var maxSpeed = WALK_SPEED * (wantsSprint ? SPRINT_MULT : 1) * (inWater ? WATER_MULT : 1);

    var targetVX = 0, targetVZ = 0;
    if (moveX || moveZ) {
      var forward = { x: -Math.sin(orbitYaw), z: -Math.cos(orbitYaw) };
      var right = { x: Math.cos(orbitYaw), z: -Math.sin(orbitYaw) };
      targetVX = (forward.x * -moveZ + right.x * moveX) * maxSpeed;
      targetVZ = (forward.z * -moveZ + right.z * moveX) * maxSpeed;
    }
    curVel.x += (targetVX - curVel.x) * Math.min(1, dt * 14);
    curVel.z += (targetVZ - curVel.z) * Math.min(1, dt * 14);

    var nx = player.position.x + curVel.x * dt;
    var nz = player.position.z + curVel.z * dt;
    var px = player.position.x, pz = player.position.z;
    if (!BR.blocked(level, nx, pz, PLAYER_RADIUS, px, pz)) player.position.x = nx; else curVel.x = 0;
    if (!BR.blocked(level, player.position.x, nz, PLAYER_RADIUS, player.position.x, pz)) player.position.z = nz; else curVel.z = 0;
    player.position.y = BR.groundAt(level, player.position.x, player.position.z);

    var speedMag = Math.hypot(curVel.x, curVel.z);
    if (speedMag > 0.3) {
      player.rotation.y = lerpAngle(player.rotation.y, Math.atan2(-curVel.x, -curVel.z), 0.26);
    }
    if (playerRig) BR.stepRig(playerRig, speedMag * (wantsSprint ? 1.5 : 1), dt);
    setWalking(playerAnim, speedMag > 0.3);
    if (playerAnim.mixer) {
      playerAnim.mixer.timeScale = wantsSprint ? 1.6 : 1;
      playerAnim.mixer.update(dt);
    }

    // Footsteps double as a water cue.
    stepTimer -= dt;
    if (speedMag > 0.6 && stepTimer <= 0) {
      stepTimer = wantsSprint ? 0.3 : 0.46;
      if (inWater) noise(0.18, 0.06, 0, 2200);
      else noise(0.07, 0.035, 0, 700);
    }

    // Exit
    if (exitDoor) {
      doorToastCooldown -= dt;
      var dDist = Math.hypot(player.position.x - exitDoor.position.x, player.position.z - exitDoor.position.z);
      if (dDist < 1.8) {
        if (!doorLocked) endGame('win');
        else if (doorToastCooldown <= 0) {
          showToast('열쇠가 부족하다 (' + keyCount + '/' + KEYS_NEEDED + ')');
          doorToastCooldown = 2.5;
        }
      } else if (dDist < 16 && Math.random() < dt * 0.6) {
        tone(70, 0.5, 'sine', 0.02, panFor(exitDoor.position.x, exitDoor.position.z));
      }
    }

    // Nearby unsolved books whisper so a map-less level stays findable.
    bookPingTimer -= dt;
    if (bookPingTimer <= 0) {
      bookPingTimer = 1.6;
      var nearest = null, nearestD = 15;
      books.forEach(function (b) {
        if (b.solved) return;
        var d = Math.hypot(player.position.x - b.mesh.position.x, player.position.z - b.mesh.position.z);
        if (d < nearestD) { nearestD = d; nearest = b; }
      });
      if (nearest) {
        tone(1180, 0.11, 'sine', 0.018 + (15 - nearestD) * 0.003,
          panFor(nearest.mesh.position.x, nearest.mesh.position.z));
      }
    }
  }

  // =========================================================================
  // TENSION
  // =========================================================================
  function updateTension(dt) {
    var nearest = Infinity;
    var dT = Math.hypot(teacher.position.x - player.position.x, teacher.position.z - player.position.z);
    nearest = Math.min(nearest, dT);
    if (lurkerActive) {
      nearest = Math.min(nearest, Math.hypot(lurker.position.x - player.position.x, lurker.position.z - player.position.z));
    }

    var proximity = clamp(1 - (nearest - 2) / 15, 0, 1);
    if (teacherState === 'chase') proximity = Math.max(proximity, 0.55);
    danger += (proximity - danger) * Math.min(1, dt * 3);

    if (!watcherActive || !isObserved(watcher, 40, 0.72)) {
      fear = Math.max(0, fear - WATCHER_FEAR_DECAY * dt);
    }

    var vig = 0.32 + danger * 0.42 + (fear / 100) * 0.2;
    vignetteEl.style.opacity = Math.min(0.95, vig);
    vignetteEl.classList.toggle('alarm', teacherState === 'chase' || danger > 0.7);

    drawStatic(fear / 100);
    if (hasMap) drawMinimap();
    if (blackoutFlash > 0) blackoutFlash = Math.max(0, blackoutFlash - dt * 1.5);
    if (whineGain && actx) {
      whineGain.gain.value = (fear / 100) * 0.03;
      whineOsc.frequency.value = 2100 + (fear / 100) * 1500;
    }
    if (droneGain) droneGain.gain.value = 0.03 + danger * 0.035;

    heartTimer -= dt;
    if (danger > 0.16 && heartTimer <= 0) {
      heartTimer = 1.15 - danger * 0.8;
      heartbeat(danger);
    }
  }

  // =========================================================================
  // MAIN LOOP
  // =========================================================================
  var clock = new THREE.Clock();
  function animate() {
    requestAnimationFrame(animate);
    var dt = Math.min(clock.getDelta(), 0.05);

    if ((gameState === 'playing' || gameState === 'question') && level) {
      elapsed += dt;
      timerEl.textContent = formatTime(elapsed);

      flowTimer -= dt;
      if (flowTimer <= 0) {
        flowTimer = 0.3;
        var pt = BR.tileOf(player.position.x, player.position.z);
        playerFlow = BR.flowField(level, pt.tx, pt.tz);
      }

      if (gameState === 'playing') {
        updateHide(dt);
        if (!hidden) updatePlayer(dt);
      }

      updateTeacher(dt);
      updateLurker(dt);
      updateWatcher(dt);
      updateTension(dt);
      updateLights(dt);
      updateFlashlight(dt);
      updateAtmosphere(dt);
      updateCamera(dt);
    }

    renderer.render(scene, camera);
  }

  resize();
  animate();
})();
