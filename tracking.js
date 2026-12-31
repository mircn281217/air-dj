import { FilesetResolver, HandLandmarker } from "./vision_bundle.js";
import { smoothLandmarks } from "./gestures.js";

export async function startTracking(video, canvas, onFrame) {
  const vision = await FilesetResolver.forVisionTasks("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/wasm");
  const landmarker = await HandLandmarker.createFromOptions(vision, {
    baseOptions: { modelAssetPath: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task", delegate: "GPU" },
    runningMode: "VIDEO",
    numHands: 2,
    minHandDetectionConfidence: 0.5,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });

  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
    audio: false,
  });
  video.srcObject = stream;
  await video.play();

  const ctx = canvas.getContext("2d");
  let lastVideoTime = -1;
  let busy = false;
  let latestStamp = 0;
  const filters = [null, null];
  let cameraMs = 0;
  let trackingMs = 0;

  function resize() {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  }
  resize();
  window.addEventListener("resize", resize);

  async function loop() {
    const now = performance.now();
    if (video.readyState >= 2 && video.currentTime !== lastVideoTime) {
      lastVideoTime = video.currentTime;
      latestStamp = now;
      cameraMs = 16; // estimate: one camera frame at ~60 fps, labeled as estimate in the UI
      if (!busy) {
        busy = true;
        const t0 = performance.now();
        let result = null;
        try {
          result = landmarker.detectForVideo(video, t0);
        } catch (err) {
          console.warn(err);
        }
        trackingMs = performance.now() - t0;
        busy = false;
        const hands = [];
        if (result && result.landmarks) {
          for (let i = 0; i < result.landmarks.length; i++) {
            // Mirror X so the drawing matches the mirrored camera view.
            const raw = result.landmarks[i].map((p) => ({ x: 1 - p.x, y: p.y, z: p.z }));
            const sm = smoothLandmarks(filters[i], raw, now);
            filters[i] = sm.filters;
            const cat = result.handednesses && result.handednesses[i] && result.handednesses[i][0];
            hands.push({ lm: sm.lm, label: cat ? cat.categoryName : "" });
          }
        }
        for (let i = result && result.landmarks ? result.landmarks.length : 0; i < 2; i++) filters[i] = null;
        drawHands(ctx, canvas, hands.map((h) => h.lm));
        onFrame({ hands, cameraMs, trackingMs, ageMs: performance.now() - latestStamp });
      }
    } else if (!video.srcObject) {
      onFrame({ hands: [], cameraMs, trackingMs, ageMs: 0 });
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
}

function drawHands(ctx, canvas, hands) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.lineWidth = 2;
  for (const lm of hands) {
    ctx.strokeStyle = "rgba(125,255,179,.85)";
    ctx.fillStyle = "rgba(255,255,255,.9)";
    const pts = lm.map((p) => ({ x: p.x * canvas.width, y: p.y * canvas.height }));
    const bones = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[0,9],[9,10],[10,11],[11,12],[0,13],[13,14],[14,15],[15,16],[0,17],[17,18],[18,19],[19,20],[5,9],[9,13],[13,17]];
    ctx.beginPath();
    for (const [a, b] of bones) {
      ctx.moveTo(pts[a].x, pts[a].y);
      ctx.lineTo(pts[b].x, pts[b].y);
    }
    ctx.stroke();
    for (const p of pts) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.beginPath();
    ctx.arc(pts[8].x, pts[8].y, 10, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(76,195,255,.95)";
    ctx.stroke();
  }
}
