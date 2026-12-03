const KEY = "taatid-v1";
const ROUND_CHOICES = [5, 10, 20];
const HOLD_MS = 1200;
const MISS_MS = 4000;
const FLASH_MS = 1100;
const COUNTDOWN_FROM = 5;

const app = document.querySelector("#app");
const screens = {
  home: document.querySelector("#screen-home"),
  countdown: document.querySelector("#screen-countdown"),
  play: document.querySelector("#screen-play"),
  summary: document.querySelector("#screen-summary"),
};

const recordValue = document.querySelector("#record-value");
const historyLine = document.querySelector("#history-line");
const iosHint = document.querySelector("#ios-hint");
const exitFsBtn = document.querySelector("#exit-fs-btn");
const startBtn = document.querySelector("#start-btn");
const roundButtons = [...document.querySelectorAll("[data-rounds]")];
const cancelBtn = document.querySelector("#cancel-btn");
const countNum = document.querySelector("#count-num");
const roundLabel = document.querySelector("#round-label");
const exitHint = document.querySelector("#exit-hint");
const waitView = document.querySelector("#wait-view");
const goView = document.querySelector("#go-view");
const flashView = document.querySelector("#flash-view");
const flashValue = document.querySelector("#flash-value");
const flashSub = document.querySelector("#flash-sub");
const lastLabel = document.querySelector("#last-label");
const sumAvg = document.querySelector("#sum-avg");
const sumGrade = document.querySelector("#sum-grade");
const sumBest = document.querySelector("#sum-best");
const sumWorst = document.querySelector("#sum-worst");
const sumRecord = document.querySelector("#sum-record");
const sumRecordLabel = document.querySelector("#sum-record-label");
const sumEarly = document.querySelector("#sum-early");
const sumLeft = document.querySelector("#sum-left");
const sumRight = document.querySelector("#sum-right");
const sumList = document.querySelector("#sum-list");
const againBtn = document.querySelector("#again-btn");
const homeBtn = document.querySelector("#home-btn");
const playScreen = screens.play;

let rounds = 5;
let trials = [];
let deck = [];
let early = 0;
let wrong = 0;
let state = "home";
let session = false;
let epoch = 0;
let stimulusAt = 0;
let pointerId = null;
let holding = false;
let holdTimer = 0;
const timers = new Set();
let wakeLock = null;
let audioCtx = null;

function emptyStore() {
  return { best: null, sessions: [], rounds: 5 };
}

function loadStore() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "null");
    if (!raw || typeof raw !== "object") return emptyStore();
    const sessions = Array.isArray(raw.sessions)
      ? raw.sessions.filter(isSession).slice(0, 12)
      : [];
    return {
      best: Number.isFinite(raw.best) ? raw.best : null,
      sessions,
      rounds: ROUND_CHOICES.includes(raw.rounds) ? raw.rounds : 5,
    };
  } catch {
    return emptyStore();
  }
}

function isSession(item) {
  return item && Number.isFinite(item.avg) && Number.isFinite(item.t);
}

function saveStore(store) {
  try {
    localStorage.setItem(KEY, JSON.stringify(store));
  } catch {
    /* Private mode and full storage can reject writes. The session still ran. */
  }
}

function grade(ms) {
  if (ms < 450) return "Flash";
  if (ms < 650) return "Good";
  if (ms < 850) return "Ok";
  return "Slow";
}

function randomDelay() {
  const min = 1300;
  const max = 3600;
  return Math.round(min + Math.random() * (max - min));
}

function dealFeet(count) {
  const larger = Math.ceil(count / 2);
  const smaller = count - larger;
  const leftHeavy = Math.random() < 0.5;
  const deckOrder = [
    ...Array(leftHeavy ? larger : smaller).fill("left"),
    ...Array(leftHeavy ? smaller : larger).fill("right"),
  ];
  for (let index = deckOrder.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    [deckOrder[index], deckOrder[swap]] = [deckOrder[swap], deckOrder[index]];
  }
  return deckOrder;
}

function currentFoot() {
  return deck[trials.length] === "right" ? "right" : "left";
}

function footLabel(foot) {
  return foot === "right" ? "Right" : "Left";
}

function footTone(foot) {
  return foot === "right" ? "tone-right" : "tone-left";
}

function mean(values) {
  if (!values.length) return null;
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

function unlockAudio() {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;
  if (!audioCtx) audioCtx = new AudioCtx();
  if (audioCtx.state === "suspended") {
    const pending = audioCtx.resume();
    if (pending && typeof pending.catch === "function") pending.catch(() => {});
  }
  return audioCtx;
}

function playFoot(foot) {
  try {
    const ctx = unlockAudio();
    if (!ctx) return;
    const now = ctx.currentTime;
    const high = foot === "right";
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = high ? "triangle" : "sine";
    osc.frequency.setValueAtTime(high ? 660 : 294, now);
    if (high) osc.frequency.exponentialRampToValueAtTime(990, now + 0.12);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(high ? 0.28 : 0.42, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
    osc.connect(gain);
    if (typeof ctx.createStereoPanner === "function") {
      const pan = ctx.createStereoPanner();
      pan.pan.setValueAtTime(high ? 0.85 : -0.85, now);
      gain.connect(pan);
      pan.connect(ctx.destination);
    } else {
      gain.connect(ctx.destination);
    }
    osc.start(now);
    osc.stop(now + 0.2);
  } catch {
    /* Color and text still say which foot if audio is blocked. */
  }
}

function later(fn, ms) {
  const stamp = epoch;
  const timer = setTimeout(() => {
    timers.delete(timer);
    if (stamp !== epoch) return;
    fn();
  }, ms);
  timers.add(timer);
}

function invalidate() {
  epoch += 1;
  for (const timer of timers) clearTimeout(timer);
  timers.clear();
}

function vibrate(pattern) {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* Some browsers throw if vibration is blocked. */
  }
}

function isFullscreen() {
  return Boolean(document.fullscreenElement || document.webkitFullscreenElement);
}

function requestFs() {
  const el = document.documentElement;
  const req = el.requestFullscreen || el.webkitRequestFullscreen;
  if (!req || isFullscreen()) return;
  try {
    const pending = req.call(el);
    if (pending && typeof pending.catch === "function") pending.catch(() => {});
  } catch {
    /* iPhone Safari rejects fullscreen outside the home-screen app. */
  }
}

function exitFs() {
  const exit = document.exitFullscreen || document.webkitExitFullscreen;
  if (!exit || !isFullscreen()) return;
  try {
    const pending = exit.call(document);
    if (pending && typeof pending.catch === "function") pending.catch(() => {});
  } catch {
    /* Leaving fullscreen is optional if the browser keeps its own chrome. */
  }
}

function updateFsButton() {
  exitFsBtn.hidden = !isFullscreen();
}

async function lockWake() {
  if (!("wakeLock" in navigator)) return;
  try {
    wakeLock = await navigator.wakeLock.request("screen");
  } catch {
    wakeLock = null;
  }
}

async function releaseWake() {
  try {
    await wakeLock?.release();
  } catch {
    /* Already released. */
  }
  wakeLock = null;
}

function isIos() {
  const ua = navigator.userAgent;
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

function isStandalone() {
  return window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
}

function showScreen(name) {
  for (const [key, el] of Object.entries(screens)) {
    el.hidden = key !== name;
  }
}

function clearTone() {
  app.classList.remove("tone-hit", "tone-early", "tone-miss", "tone-left", "tone-right");
}

function setPressed(count) {
  for (const button of roundButtons) {
    button.setAttribute("aria-pressed", String(Number(button.dataset.rounds) === count));
  }
}

function renderHome() {
  const store = loadStore();
  rounds = store.rounds;
  setPressed(rounds);
  recordValue.textContent = store.best == null ? "—" : `${store.best} ms`;
  if (!store.sessions.length) {
    historyLine.hidden = true;
    return;
  }
  const bits = store.sessions.slice(0, 5).map((item) => item.avg).join(" · ");
  historyLine.hidden = false;
  historyLine.textContent = `Recent: ${bits} ms`;
}

function endHold() {
  holding = false;
  clearTimeout(holdTimer);
  exitHint.classList.remove("holding");
}

function abortToHome() {
  invalidate();
  endHold();
  pointerId = null;
  session = false;
  state = "home";
  clearTone();
  void releaseWake();
  exitFs();
  showScreen("home");
  renderHome();
  updateFsButton();
}

function beginRun() {
  invalidate();
  endHold();
  pointerId = null;
  trials = [];
  deck = dealFeet(rounds);
  early = 0;
  wrong = 0;
  session = true;
  clearTone();
  showScreen("countdown");
  runCountdown(COUNTDOWN_FROM);
}

function runCountdown(n) {
  state = "countdown";
  if (n <= 0) {
    showScreen("play");
    waitRound();
    return;
  }
  countNum.textContent = String(n);
  later(() => runCountdown(n - 1), 1000);
}

function waitRound() {
  state = "wait";
  endHold();
  pointerId = null;
  clearTone();
  goView.hidden = true;
  flashView.hidden = true;
  waitView.hidden = false;
  exitHint.hidden = false;
  roundLabel.textContent = `${trials.length + 1} / ${rounds}`;
  if (trials.length) {
    const previous = trials[trials.length - 1];
    lastLabel.hidden = false;
    lastLabel.textContent = `Last ${footLabel(previous.foot).toLowerCase()} · ${previous.ms} ms`;
  } else {
    lastLabel.hidden = true;
    lastLabel.textContent = "";
  }
  later(showStimulus, randomDelay());
}

function paintFoot(foot) {
  goView.dataset.live = foot;
  for (const zone of goView.querySelectorAll(".zone")) {
    const live = zone.dataset.foot === foot;
    zone.classList.toggle("is-live", live);
    zone.classList.toggle("is-dead", !live);
    zone.textContent = live ? footLabel(foot) : "";
  }
}

function tappedFoot(event) {
  const rect = playScreen.getBoundingClientRect();
  return event.clientX - rect.left < rect.width / 2 ? "left" : "right";
}

function showStimulus() {
  if (holding) {
    endHold();
    onEarly();
    return;
  }
  const foot = currentFoot();
  state = "go";
  pointerId = null;
  exitHint.hidden = true;
  lastLabel.hidden = true;
  waitView.hidden = true;
  flashView.hidden = true;
  paintFoot(foot);
  goView.hidden = false;
  stimulusAt = performance.now();
  playFoot(foot);
  later(onMiss, MISS_MS);
}

function showFlash({ mega, sub, tone, word }) {
  state = "flash";
  endHold();
  exitHint.hidden = true;
  lastLabel.hidden = true;
  waitView.hidden = true;
  goView.hidden = true;
  flashView.hidden = false;
  flashValue.textContent = mega;
  flashValue.classList.toggle("is-word", Boolean(word));
  flashSub.textContent = sub;
  clearTone();
  if (tone) app.classList.add(tone);
  later(() => {
    if (trials.length >= rounds) finish();
    else waitRound();
  }, FLASH_MS);
}

function onEarly() {
  early += 1;
  invalidate();
  vibrate([40, 50, 40]);
  showFlash({
    word: true,
    mega: "Too soon",
    sub: "Wait for the signal",
    tone: "tone-early",
  });
}

function onHit() {
  const ms = Math.round(performance.now() - stimulusAt);
  if (ms < 100) {
    onEarly();
    return;
  }
  vibrate(20);
  invalidate();
  const foot = currentFoot();
  trials.push({ ms, foot });
  showFlash({
    word: false,
    mega: String(ms),
    sub: `ms · ${footLabel(foot)} · ${grade(ms)}`,
    tone: footTone(foot),
  });
}

function onWrongFoot(tapped) {
  wrong += 1;
  invalidate();
  vibrate([40, 50, 40]);
  showFlash({
    word: true,
    mega: "Wrong foot",
    sub: tapped === "right" ? "That was the right" : "That was the left",
    tone: footTone(tapped),
  });
}

function onMiss() {
  if (state !== "go") return;
  invalidate();
  showFlash({
    word: true,
    mega: "No tap",
    sub: "Round starts over",
  });
}

function finish() {
  session = false;
  state = "summary";
  pointerId = null;
  endHold();
  clearTone();
  const times = trials.map((trial) => trial.ms);
  const best = Math.min(...times);
  const worst = Math.max(...times);
  const avg = mean(times);
  const store = loadStore();
  const isRecord = store.best == null || best < store.best;
  if (isRecord) store.best = best;
  store.sessions.unshift({
    t: Date.now(),
    avg,
    best,
    worst,
    times,
    feet: trials.map((trial) => trial.foot),
    early,
    wrong,
  });
  store.sessions = store.sessions.slice(0, 12);
  store.rounds = rounds;
  saveStore(store);
  renderSummary({ avg, best, worst, early, wrong, isRecord, record: store.best });
  showScreen("summary");
  if (isRecord) vibrate([20, 30, 20, 30, 40]);
}

function renderSummary({ avg, best, worst, early: earlyCount, wrong: wrongCount, isRecord, record }) {
  sumAvg.textContent = String(avg);
  sumGrade.textContent = `ms average · ${grade(avg)}`;
  sumBest.textContent = `${best} ms`;
  sumWorst.textContent = `${worst} ms`;
  sumRecord.textContent = `${record} ms`;
  sumRecordLabel.textContent = isRecord ? "New record" : "Record";
  sumRecordLabel.classList.toggle("is-hot", isRecord);
  sumLeft.textContent = formatFootAverage("left");
  sumRight.textContent = formatFootAverage("right");
  const notes = [];
  if (earlyCount > 0) notes.push(earlyCount === 1 ? "1 too soon" : `${earlyCount} too soon`);
  if (wrongCount > 0) notes.push(wrongCount === 1 ? "1 wrong foot" : `${wrongCount} wrong foot`);
  sumEarly.hidden = notes.length === 0;
  sumEarly.textContent = notes.join(" · ");
  sumList.replaceChildren();
  const max = Math.max(...trials.map((trial) => trial.ms));
  trials.forEach((trial, index) => {
    const li = document.createElement("li");
    const idx = document.createElement("span");
    idx.textContent = String(index + 1);
    const track = document.createElement("span");
    track.className = "track";
    const fill = document.createElement("span");
    fill.style.width = `${Math.max(8, Math.round((trial.ms / max) * 100))}%`;
    fill.className = trial.foot === "right" ? "is-right" : "is-left";
    if (trial.ms === best) fill.classList.add("is-best");
    track.append(fill);
    const value = document.createElement("span");
    value.textContent = `${trial.ms} ${trial.foot === "right" ? "R" : "L"}`;
    li.append(idx, track, value);
    sumList.append(li);
  });
}

function formatFootAverage(foot) {
  const avg = mean(trials.filter((trial) => trial.foot === foot).map((trial) => trial.ms));
  return avg == null ? "—" : `${avg} ms`;
}

function beginHold() {
  holding = true;
  exitHint.classList.add("holding");
  clearTimeout(holdTimer);
  holdTimer = setTimeout(() => {
    endHold();
    if (state === "wait") abortToHome();
  }, HOLD_MS);
}

function onPointerDown(event) {
  if (state !== "wait" && state !== "go") return;
  if (pointerId !== null) return;
  pointerId = event.pointerId;
  event.preventDefault();
  if (state === "go") {
    const tapped = tappedFoot(event);
    if (tapped === currentFoot()) onHit();
    else onWrongFoot(tapped);
    return;
  }
  if (event.target.closest("[data-exit]")) {
    beginHold();
    return;
  }
  onEarly();
}

function onPointerUp(event) {
  if (event.pointerId !== pointerId) return;
  pointerId = null;
  if (!holding) return;
  endHold();
  if (state === "wait") onEarly();
}

function onKeyDown(event) {
  if (event.repeat || event.code !== "Space") return;
  const target = event.target;
  if (target && typeof target.closest === "function" && target.closest("button")) return;
  if (state === "go") {
    event.preventDefault();
    onHit();
  } else if (state === "wait") {
    event.preventDefault();
    onEarly();
  }
}

function selectRounds(count) {
  rounds = count;
  setPressed(count);
  const store = loadStore();
  store.rounds = count;
  saveStore(store);
}

startBtn.addEventListener("click", () => {
  unlockAudio();
  requestFs();
  void lockWake();
  beginRun();
});

againBtn.addEventListener("click", () => {
  unlockAudio();
  requestFs();
  void lockWake();
  beginRun();
});

cancelBtn.addEventListener("click", abortToHome);
homeBtn.addEventListener("click", abortToHome);
exitFsBtn.addEventListener("click", () => {
  exitFs();
  updateFsButton();
});

for (const button of roundButtons) {
  button.addEventListener("click", () => {
    selectRounds(Number(button.dataset.rounds));
  });
}

playScreen.addEventListener("pointerdown", onPointerDown, { passive: false });
playScreen.addEventListener("contextmenu", (event) => event.preventDefault());
window.addEventListener("pointerup", onPointerUp);
window.addEventListener("pointercancel", onPointerUp);
window.addEventListener("keydown", onKeyDown);
document.addEventListener("fullscreenchange", updateFsButton);
document.addEventListener("webkitfullscreenchange", updateFsButton);
document.addEventListener("gesturestart", (event) => event.preventDefault());

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    invalidate();
    endHold();
    return;
  }
  if (session) {
    void lockWake();
    if (state === "countdown") runCountdown(3);
    else if (trials.length >= rounds) finish();
    else if (state === "wait" || state === "go" || state === "flash") waitRound();
    return;
  }
  if (state === "summary") void lockWake();
});

if (isIos() && !isStandalone()) iosHint.hidden = false;
renderHome();
updateFsButton();
