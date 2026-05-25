const video = document.getElementById("webcam");
const canvas = document.getElementById("overlay");
const ctx = canvas.getContext("2d");
const exerciseSelect = document.getElementById("exerciseSelect");
const targetInput = document.getElementById("targetInput");
const startBtn = document.getElementById("startBtn");
const resetBtn = document.getElementById("resetBtn");
const stopBtn = document.getElementById("stopBtn");
const minusBtn = document.getElementById("minusBtn");
const plusBtn = document.getElementById("plusBtn");
const remainingValue = document.getElementById("remainingValue");
const completedValue = document.getElementById("completedValue");
const stageValue = document.getElementById("stageValue");
const messageBox = document.getElementById("messageBox");
const cameraStatus = document.getElementById("cameraStatus");
const poseStatus = document.getElementById("poseStatus");
const liveHint = document.getElementById("liveHint");
const cameraEmpty = document.getElementById("cameraEmpty");

let PoseLandmarker = null;
let FilesetResolver = null;
let DrawingUtils = null;
let poseLandmarker = null;
let drawingUtils = null;
let stream = null;
let running = false;
let target = 10;
let remaining = 10;
let completed = 0;
let activeExercise = "jumping_jack";
let repState = "ready";
let lastVideoTime = -1;
let cooldownUntil = 0;
let consecutivePoseMisses = 0;
let rafId = null;

const MP_VERSION = "0.10.14";
const MODULE_URLS = [
  `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`,
  `https://unpkg.com/@mediapipe/tasks-vision@${MP_VERSION}`
];
const WASM_URLS = [
  `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}/wasm`,
  `https://unpkg.com/@mediapipe/tasks-vision@${MP_VERSION}/wasm`
];
const MODEL_URL = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task";

const LM = {
  leftShoulder: 11, rightShoulder: 12,
  leftWrist: 15, rightWrist: 16,
  leftHip: 23, rightHip: 24,
  leftKnee: 25, rightKnee: 26,
  leftAnkle: 27, rightAnkle: 28
};

function setMessage(text, type = "normal") {
  messageBox.textContent = text;
  messageBox.classList.toggle("success", type === "success");
  messageBox.classList.toggle("error", type === "error");
}

function setBusy(isBusy) {
  startBtn.disabled = isBusy || running;
  resetBtn.disabled = isBusy;
  exerciseSelect.disabled = isBusy || running;
  targetInput.disabled = isBusy || running;
  minusBtn.disabled = isBusy || running;
  plusBtn.disabled = isBusy || running;
}

function clampTarget(value) {
  const n = Number.parseInt(value || "1", 10);
  if (Number.isNaN(n)) return 1;
  return Math.max(1, Math.min(200, n));
}

function syncTargetFromExercise() {
  const option = exerciseSelect.selectedOptions[0];
  const defaultTarget = option ? option.dataset.target : 10;
  targetInput.value = defaultTarget;
  resetCounterOnly();
}

function resetCounterOnly() {
  activeExercise = exerciseSelect.value;
  target = clampTarget(targetInput.value);
  targetInput.value = target;
  remaining = target;
  completed = 0;
  repState = "ready";
  cooldownUntil = 0;
  consecutivePoseMisses = 0;
  remainingValue.textContent = remaining;
  completedValue.textContent = completed;
  stageValue.textContent = "Ready";
  liveHint.textContent = "Keep your whole body inside the camera.";
  setMessage("Tap Start Camera, allow permission, then begin.");
}

function resizeCanvasToVideo() {
  const width = video.videoWidth || video.clientWidth || 640;
  const height = video.videoHeight || video.clientHeight || 854;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
}

async function loadVisionModule() {
  if (PoseLandmarker && FilesetResolver && DrawingUtils) return;

  let lastError = null;
  for (const url of MODULE_URLS) {
    try {
      const module = await import(url);
      PoseLandmarker = module.PoseLandmarker;
      FilesetResolver = module.FilesetResolver;
      DrawingUtils = module.DrawingUtils;
      return;
    } catch (error) {
      lastError = error;
      console.warn("MediaPipe module failed:", url, error);
    }
  }
  throw lastError || new Error("MediaPipe module could not load.");
}

async function initPose() {
  if (poseLandmarker) return;

  poseStatus.textContent = "Pose: loading";
  setMessage("Loading exercise detector...");
  await loadVisionModule();

  let lastError = null;
  for (const wasmUrl of WASM_URLS) {
    try {
      const vision = await FilesetResolver.forVisionTasks(wasmUrl);

      for (const delegate of ["GPU", "CPU"]) {
        try {
          poseLandmarker = await PoseLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: MODEL_URL,
              delegate
            },
            runningMode: "VIDEO",
            numPoses: 1,
            minPoseDetectionConfidence: 0.45,
            minPosePresenceConfidence: 0.45,
            minTrackingConfidence: 0.45
          });
          drawingUtils = new DrawingUtils(ctx);
          poseStatus.textContent = `Pose: ready ${delegate}`;
          return;
        } catch (error) {
          lastError = error;
          console.warn("PoseLandmarker failed:", delegate, error);
        }
      }
    } catch (error) {
      lastError = error;
      console.warn("WASM load failed:", wasmUrl, error);
    }
  }

  throw lastError || new Error("Pose detector could not start.");
}

async function getCameraStream() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error("Camera is not supported in this browser.");
  }

  const constraintsList = [
    { video: { facingMode: "user", width: { ideal: 720 }, height: { ideal: 960 } }, audio: false },
    { video: { facingMode: "user" }, audio: false },
    { video: true, audio: false }
  ];

  let lastError = null;
  for (const constraints of constraintsList) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (error) {
      lastError = error;
      console.warn("Camera constraint failed:", constraints, error);
    }
  }
  throw lastError || new Error("Camera could not open.");
}

async function startCamera() {
  setBusy(true);
  try {
    await initPose();
    stream = await getCameraStream();
    video.srcObject = stream;
    video.setAttribute("playsinline", "");
    video.muted = true;
    await video.play();

    cameraEmpty.classList.add("hidden");
    cameraStatus.textContent = "Camera: running";
    stopBtn.disabled = false;
    running = true;
    startBtn.disabled = true;
    resetBtn.disabled = false;
    exerciseSelect.disabled = true;
    targetInput.disabled = true;
    minusBtn.disabled = true;
    plusBtn.disabled = true;
    rafId = requestAnimationFrame(loop);
  } catch (error) {
    console.error(error);
    stopCamera(false);
    const msg = friendlyError(error);
    setMessage(msg, "error");
    liveHint.textContent = msg;
  } finally {
    if (!running) setBusy(false);
  }
}

function friendlyError(error) {
  const name = error && error.name ? error.name : "";
  const text = String((error && error.message) || error || "");

  if (location.protocol !== "https:" && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") {
    return "Open this using HTTPS. On Render, use the https:// link so the camera can work.";
  }
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return "Camera permission was blocked. Tap the lock icon in the browser and allow Camera.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "No camera was found on this device.";
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return "The camera is already used by another app. Close other camera apps and try again.";
  }
  if (text.toLowerCase().includes("mediapipe") || text.toLowerCase().includes("fetch") || text.toLowerCase().includes("load")) {
    return "Exercise detector needs internet to load. Refresh once, then tap Start Camera again.";
  }
  return "Camera could not start. Refresh the page, allow Camera, and try again.";
}

function stopCamera(showMessage = true) {
  running = false;
  if (rafId) cancelAnimationFrame(rafId);
  rafId = null;

  if (stream) {
    stream.getTracks().forEach(track => track.stop());
    stream = null;
  }
  video.srcObject = null;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  cameraEmpty.classList.remove("hidden");
  cameraStatus.textContent = "Camera: stopped";
  poseStatus.textContent = poseLandmarker ? "Pose: ready" : "Pose: not ready";
  stopBtn.disabled = true;
  startBtn.disabled = false;
  resetBtn.disabled = false;
  exerciseSelect.disabled = false;
  targetInput.disabled = false;
  minusBtn.disabled = false;
  plusBtn.disabled = false;
  if (showMessage) setMessage("Camera stopped. Tap Start Camera to play again.");
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function angleDeg(a, b, c) {
  const ab = { x: a.x - b.x, y: a.y - b.y };
  const cb = { x: c.x - b.x, y: c.y - b.y };
  const dot = ab.x * cb.x + ab.y * cb.y;
  const mag1 = Math.hypot(ab.x, ab.y);
  const mag2 = Math.hypot(cb.x, cb.y);
  if (mag1 === 0 || mag2 === 0) return 180;
  const cos = Math.max(-1, Math.min(1, dot / (mag1 * mag2)));
  return Math.acos(cos) * 180 / Math.PI;
}

function avg(...values) {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function hasLandmarks(p, list) {
  return list.every(i => p[i] && (p[i].visibility === undefined || p[i].visibility > 0.30));
}

function hasCoreLandmarks(p) {
  return hasLandmarks(p, [LM.leftShoulder, LM.rightShoulder, LM.leftHip, LM.rightHip, LM.leftKnee, LM.rightKnee, LM.leftAnkle, LM.rightAnkle]);
}

function recordRep(stageText) {
  const now = performance.now();
  if (now < cooldownUntil || remaining <= 0) return;
  completed += 1;
  remaining = Math.max(0, target - completed);
  completedValue.textContent = completed;
  remainingValue.textContent = remaining;
  stageValue.textContent = stageText;
  cooldownUntil = now + 550;

  if (remaining <= 0) {
    setMessage("SUCCESS! Great job! 🎉", "success");
    stageValue.textContent = "Success";
    liveHint.textContent = "You finished the exercise!";
  } else {
    setMessage(`${remaining} rep${remaining === 1 ? "" : "s"} left. Keep going!`);
  }
}

function processJumpingJack(p) {
  if (!hasLandmarks(p, [LM.leftWrist, LM.rightWrist])) {
    stageValue.textContent = "Hands?";
    liveHint.textContent = "Show both hands and feet.";
    return;
  }

  const shoulderWidth = distance(p[LM.leftShoulder], p[LM.rightShoulder]);
  const ankleWidth = distance(p[LM.leftAnkle], p[LM.rightAnkle]);
  const wristsUp = p[LM.leftWrist].y < p[LM.leftShoulder].y && p[LM.rightWrist].y < p[LM.rightShoulder].y;
  const wristsDown = p[LM.leftWrist].y > p[LM.leftHip].y && p[LM.rightWrist].y > p[LM.rightHip].y;
  const legsOpen = ankleWidth > shoulderWidth * 1.18;
  const legsClosed = ankleWidth < shoulderWidth * 1.02;

  if (wristsUp && legsOpen) {
    repState = "open";
    stageValue.textContent = "Open";
    liveHint.textContent = "Good! Now close.";
  } else if (repState === "open" && wristsDown && legsClosed) {
    repState = "closed";
    recordRep("Closed");
    liveHint.textContent = "Jumping jack counted!";
  } else if (wristsDown && legsClosed) {
    repState = "closed";
    stageValue.textContent = "Ready";
    liveHint.textContent = "Open arms and legs.";
  }
}

function processSquat(p) {
  const leftKnee = angleDeg(p[LM.leftHip], p[LM.leftKnee], p[LM.leftAnkle]);
  const rightKnee = angleDeg(p[LM.rightHip], p[LM.rightKnee], p[LM.rightAnkle]);
  const kneeAngle = avg(leftKnee, rightKnee);

  if (kneeAngle < 125) {
    repState = "down";
    stageValue.textContent = "Down";
    liveHint.textContent = "Good! Now stand up.";
  } else if (repState === "down" && kneeAngle > 155) {
    repState = "up";
    recordRep("Up");
    liveHint.textContent = "Squat counted!";
  } else if (kneeAngle > 155) {
    repState = "up";
    stageValue.textContent = "Ready";
    liveHint.textContent = "Bend your knees to squat.";
  }
}

function processLunge(p) {
  const leftKnee = angleDeg(p[LM.leftHip], p[LM.leftKnee], p[LM.leftAnkle]);
  const rightKnee = angleDeg(p[LM.rightHip], p[LM.rightKnee], p[LM.rightAnkle]);
  const minKnee = Math.min(leftKnee, rightKnee);
  const maxKnee = Math.max(leftKnee, rightKnee);
  const hipY = avg(p[LM.leftHip].y, p[LM.rightHip].y);
  const kneeY = avg(p[LM.leftKnee].y, p[LM.rightKnee].y);
  const bodyLowered = hipY > kneeY - 0.11;

  if (minKnee < 130 && maxKnee > 125 && bodyLowered) {
    repState = "down";
    stageValue.textContent = "Down";
    liveHint.textContent = "Good! Now stand up.";
  } else if (repState === "down" && leftKnee > 150 && rightKnee > 150) {
    repState = "up";
    recordRep("Up");
    liveHint.textContent = "Lunge counted!";
  } else if (leftKnee > 150 && rightKnee > 150) {
    repState = "up";
    stageValue.textContent = "Ready";
    liveHint.textContent = "Step and bend to lunge.";
  }
}

function processExercise(landmarks) {
  if (remaining <= 0) return;

  if (!hasCoreLandmarks(landmarks)) {
    stageValue.textContent = "Move back";
    liveHint.textContent = "Move back. Show head, body, knees, and feet.";
    return;
  }

  if (activeExercise === "jumping_jack") processJumpingJack(landmarks);
  else if (activeExercise === "squat") processSquat(landmarks);
  else if (activeExercise === "lunge") processLunge(landmarks);
}

function drawPose(result) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!drawingUtils || !PoseLandmarker) return;
  const landmarks = result.landmarks || [];
  for (const pose of landmarks) {
    drawingUtils.drawConnectors(pose, PoseLandmarker.POSE_CONNECTIONS, { color: "#38b80f", lineWidth: 4 });
    drawingUtils.drawLandmarks(pose, { color: "#ffce24", lineWidth: 2, radius: 3 });
  }
}

function loop() {
  if (!running || !poseLandmarker) return;
  resizeCanvasToVideo();

  if (video.readyState >= 2 && video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    const result = poseLandmarker.detectForVideo(video, performance.now());
    drawPose(result);

    if (result.landmarks && result.landmarks.length > 0) {
      consecutivePoseMisses = 0;
      poseStatus.textContent = "Pose: detected";
      processExercise(result.landmarks[0]);
    } else {
      consecutivePoseMisses += 1;
      poseStatus.textContent = "Pose: not detected";
      if (consecutivePoseMisses > 20) {
        stageValue.textContent = "No body";
        liveHint.textContent = "No body detected. Step back and use bright light.";
      }
    }
  }

  rafId = requestAnimationFrame(loop);
}

exerciseSelect.addEventListener("change", syncTargetFromExercise);
targetInput.addEventListener("change", resetCounterOnly);
targetInput.addEventListener("input", () => {
  targetInput.value = clampTarget(targetInput.value);
  if (!running) resetCounterOnly();
});
minusBtn.addEventListener("click", () => {
  targetInput.value = Math.max(1, clampTarget(targetInput.value) - 1);
  resetCounterOnly();
});
plusBtn.addEventListener("click", () => {
  targetInput.value = Math.min(200, clampTarget(targetInput.value) + 1);
  resetCounterOnly();
});
startBtn.addEventListener("click", async () => {
  resetCounterOnly();
  await startCamera();
  if (running) setMessage(`Start ${exerciseSelect.selectedOptions[0].textContent}. ${remaining} reps left.`);
});
resetBtn.addEventListener("click", resetCounterOnly);
stopBtn.addEventListener("click", () => stopCamera(true));

window.addEventListener("pagehide", () => stopCamera(false));
window.addEventListener("resize", resizeCanvasToVideo);

syncTargetFromExercise();
