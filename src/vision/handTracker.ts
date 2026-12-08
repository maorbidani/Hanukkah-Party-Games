import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { HandTrackerState, PlayerSide } from '../types/game';

export interface TrackedFinger {
  id: number;
  normX: number; // Screen-aligned mirrored 0..1 (Landmark 9 palm center)
  normY: number; // Screen-aligned 0..1 (Landmark 9 palm center)
  prevNormX: number; // Previous frame X for continuous sweep collision
  prevNormY: number; // Previous frame Y for continuous sweep collision
  vx: number;
  vy: number;
  speed: number;
  side: PlayerSide;
}

interface TrailSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  alpha: number;
  size: number;
  color: string;
}

const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

const PROC_W = 320;
const PROC_H = 240;
const DETECT_INTERVAL_MS = 16; // process every fresh camera frame immediately (~30-60Hz, guarded by isDetecting + lastVideoTime)
const PREDICT_SEC = 0.14; // compensates for webcam shutter/display pipeline latency
const MAX_PREDICT_OFFSET = 0.13;

export class HandTracker {
  private landmarker: HandLandmarker | null = null;
  private initPromise: Promise<void> | null = null;
  private status: HandTrackerState['status'] = 'idle';
  private lastVideoTime: number = -1;
  private fingers: TrackedFinger[] = [];
  private prevRawPos: Partial<Record<PlayerSide, { x: number; y: number; time: number; vx: number; vy: number }>> = {};
  private trailSparks: TrailSpark[] = [];
  private lastUpdateMs: number = 0;
  private isDetecting: boolean = false;
  private lastDetectMs: number = 0;
  private procCanvas: HTMLCanvasElement | null = null;
  private procCtx: CanvasRenderingContext2D | null = null;
  private lowLightMode: boolean = false;
  private appliedLowLight: boolean = false;
  private isUpdatingOptions: boolean = false;
  private readonly lowLightLut = new Uint8ClampedArray(256);
  private lastLutBucket: number = -1;

  public setLowLightMode(enabled: boolean): void {
    this.lowLightMode = enabled;
  }

  public isLowLightMode(): boolean {
    return this.lowLightMode;
  }

  public getStatus(): HandTrackerState['status'] {
    return this.status;
  }

  public getFingers(): TrackedFinger[] {
    return this.fingers;
  }

  public async initialize(): Promise<void> {
    if (this.status === 'ready') return;
    if (this.initPromise) return this.initPromise;

    this.status = 'loading';
    this.initPromise = (async () => {
      try {
        const vision = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
        const initialLowLight = this.lowLightMode;
        const conf = initialLowLight ? 0.25 : 0.5;
        try {
          this.landmarker = await HandLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: MODEL_URL,
              delegate: 'GPU',
            },
            runningMode: 'VIDEO',
            numHands: 4,
            minHandDetectionConfidence: conf,
            minHandPresenceConfidence: conf,
            minTrackingConfidence: conf,
          });
        } catch {
          this.landmarker = await HandLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: MODEL_URL,
              delegate: 'CPU',
            },
            runningMode: 'VIDEO',
            numHands: 4,
            minHandDetectionConfidence: conf,
            minHandPresenceConfidence: conf,
            minTrackingConfidence: conf,
          });
        }
        this.appliedLowLight = initialLowLight;
        this.status = 'ready';
      } catch (err) {
        console.warn('MediaPipe HandLandmarker initialization failed, using motion fallback:', err);
        this.status = 'error';
      }
    })();

    return this.initPromise;
  }

  /**
   * Ultra-fast (~0.4ms) adaptive gamma + gain night-vision lift on the 320x240 detection canvas.
   * Brightens dark hands/fingers for MediaPipe without touching the displayed video stream.
   */
  private enhanceLowLightFrame(ctx: CanvasRenderingContext2D): void {
    if (typeof ctx.getImageData !== 'function' || typeof ctx.putImageData !== 'function') {
      return;
    }
    const imageData = ctx.getImageData(0, 0, PROC_W, PROC_H);
    const data = imageData.data;
    const len = data.length;

    // Strided luma estimate (~4,800 samples)
    let lumaSum = 0;
    let sampleCount = 0;
    for (let i = 0; i < len; i += 64) {
      lumaSum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      sampleCount++;
    }
    const avgLuma = sampleCount > 0 ? lumaSum / sampleCount : 128;

    // Cache LUT per 4-luma bucket to skip 256 Math.pow() calls on steady frames
    const bucket = Math.round(avgLuma / 4);
    const lut = this.lowLightLut;
    if (bucket !== this.lastLutBucket) {
      this.lastLutBucket = bucket;
      // Even in moderate dimness lift contrast; in deep dark boost up to 2.75x + gamma curve
      const gain = avgLuma < 120 ? Math.min(2.75, Math.max(1.25, 132 / Math.max(16, avgLuma))) : 1.15;
      const gamma = avgLuma < 90 ? 0.54 : 0.72;
      for (let v = 0; v < 256; v++) {
        const lifted = Math.pow(v / 255, gamma) * 255 * gain;
        lut[v] = lifted > 255 ? 255 : lifted < 0 ? 0 : lifted | 0;
      }
    }

    for (let i = 0; i < len; i += 4) {
      data[i] = lut[data[i]];
      data[i + 1] = lut[data[i + 1]];
      data[i + 2] = lut[data[i + 2]];
    }

    ctx.putImageData(imageData, 0, 0);
  }

  /**
   * Maps raw video normalized coordinates (0..1) into mirrored object-cover viewport coordinates (0..1).
   */
  private mapToMirroredViewport(
    rawX: number,
    rawY: number,
    videoW: number,
    videoH: number,
    viewW: number,
    viewH: number
  ): { normX: number; normY: number } {
    const mirroredX = 1 - rawX;
    if (videoW <= 0 || videoH <= 0 || viewW <= 0 || viewH <= 0) {
      return { normX: mirroredX, normY: rawY };
    }

    const videoAspect = videoW / videoH;
    const viewAspect = viewW / viewH;

    if (viewAspect > videoAspect) {
      const scale = viewW / videoW;
      const renderedH = videoH * scale;
      const offsetY = (viewH - renderedH) / 2;
      return {
        normX: mirroredX,
        normY: (rawY * renderedH + offsetY) / viewH,
      };
    } else {
      const scale = viewH / videoH;
      const renderedW = videoW * scale;
      const offsetX = (viewW - renderedW) / 2;
      return {
        normX: (mirroredX * renderedW + offsetX) / viewW,
        normY: rawY,
      };
    }
  }

  public update(video: HTMLVideoElement | null, viewW: number, viewH: number, dt: number): void {
    const now = performance.now();
    this.lastUpdateMs = now;

    // Update trailing sparks
    for (let i = this.trailSparks.length - 1; i >= 0; i--) {
      const sp = this.trailSparks[i];
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.alpha -= 2.8 * dt;
      if (sp.alpha <= 0.02) {
        this.trailSparks.splice(i, 1);
      }
    }

    if (
      !this.landmarker ||
      this.status !== 'ready' ||
      !video ||
      video.readyState < 2 ||
      video.videoWidth === 0 ||
      video.videoHeight === 0
    ) {
      this.fingers = [];
      return;
    }

    if (
      this.lowLightMode !== this.appliedLowLight &&
      !this.isDetecting &&
      !this.isUpdatingOptions &&
      typeof this.landmarker.setOptions === 'function'
    ) {
      const targetLowLight = this.lowLightMode;
      const conf = targetLowLight ? 0.25 : 0.5;
      this.isUpdatingOptions = true;
      this.appliedLowLight = targetLowLight;
      void this.landmarker
        .setOptions({
          minHandDetectionConfidence: conf,
          minHandPresenceConfidence: conf,
          minTrackingConfidence: conf,
        })
        .catch(() => {})
        .finally(() => {
          this.isUpdatingOptions = false;
        });
      return;
    }

    // Frame Skipping Guard: run MediaPipe only when not already detecting, interval elapsed, and video advanced
    if (
      this.isDetecting ||
      this.isUpdatingOptions ||
      now - this.lastDetectMs < DETECT_INTERVAL_MS ||
      video.currentTime === this.lastVideoTime
    ) {
      // Between MediaPipe frames, smoothly project cursor along current velocity for zero-lag feel
      const projFactor = this.lowLightMode ? 0.95 : 0.85;
      const damp = this.lowLightMode ? 0.96 : 0.92;
      for (const f of this.fingers) {
        f.prevNormX = f.normX;
        f.prevNormY = f.normY;
        if (f.speed > 0.06) {
          f.normX = Math.max(0.02, Math.min(0.98, f.normX + f.vx * dt * projFactor));
          f.normY = Math.max(0.02, Math.min(0.98, f.normY + f.vy * dt * projFactor));
          f.vx *= damp;
          f.vy *= damp;
        }
      }
      return;
    }

    this.isDetecting = true;
    this.lastDetectMs = now;
    this.lastVideoTime = video.currentTime;

    let result;
    try {
      // Draw webcam onto opaque hidden 320x240 canvas so mobile CPU/GPU never processes full HD frames
      if (!this.procCanvas && typeof document !== 'undefined') {
        this.procCanvas = document.createElement('canvas');
        this.procCanvas.width = PROC_W;
        this.procCanvas.height = PROC_H;
        this.procCtx = this.procCanvas.getContext('2d', { alpha: false, willReadFrequently: true });
      }

      let inputSource: HTMLVideoElement | HTMLCanvasElement = video;
      if (this.procCanvas && this.procCtx) {
        this.procCtx.drawImage(video, 0, 0, PROC_W, PROC_H);
        if (this.lowLightMode) {
          this.enhanceLowLightFrame(this.procCtx);
        }
        inputSource = this.procCanvas;
      }

      result = this.landmarker.detectForVideo(inputSource, now);
    } catch {
      return;
    } finally {
      this.isDetecting = false;
    }

    const hands = result?.landmarks ?? [];
    if (hands.length === 0) {
      this.fingers = [];
      return;
    }

    // Collect candidates per side, then enforce STRICTLY 1 cursor per player (max 1 left, max 1 right)
    const candidatesBySide: Record<PlayerSide, Array<{ rawX: number; rawY: number }>> = {
      left: [],
      right: [],
    };

    for (let i = 0; i < hands.length; i++) {
      const landmarks = hands[i];
      // Landmark 9 = Middle Finger MCP (center of palm)
      const palmCenter = landmarks[9] || landmarks[0] || landmarks[8];
      if (!palmCenter) continue;

      const { normX, normY } = this.mapToMirroredViewport(
        palmCenter.x,
        palmCenter.y,
        video.videoWidth,
        video.videoHeight,
        viewW,
        viewH
      );
      const clampedX = Math.max(0.01, Math.min(0.99, normX));
      const clampedY = Math.max(0.01, Math.min(0.99, normY));
      const side: PlayerSide = clampedX < 0.5 ? 'left' : 'right';
      candidatesBySide[side].push({ rawX: clampedX, rawY: clampedY });
    }

    const nextFingers: TrackedFinger[] = [];
    const sides: PlayerSide[] = ['left', 'right'];

    for (let sIdx = 0; sIdx < sides.length; sIdx++) {
      const side = sides[sIdx];
      const candidates = candidatesBySide[side];
      if (candidates.length === 0) {
        const stale = this.prevRawPos[side];
        if (stale && now - stale.time > 260) {
          delete this.prevRawPos[side];
        }
        continue;
      }

      // Pick ONLY ONE primary hand for this player (closest to previous active hand on that side, or highest raised hand)
      const prevRaw = this.prevRawPos[side];
      let chosen = candidates[0];
      if (candidates.length > 1) {
        if (prevRaw && now - prevRaw.time < 450) {
          let bestDist = Infinity;
          for (const c of candidates) {
            const d = Math.hypot(c.rawX - prevRaw.x, c.rawY - prevRaw.y);
            if (d < bestDist) {
              bestDist = d;
              chosen = c;
            }
          }
        } else {
          // Prefer whichever hand is raised higher on screen (smaller Y)
          for (const c of candidates) {
            if (c.rawY < chosen.rawY) {
              chosen = c;
            }
          }
        }
      }

      const prevTracked = this.fingers.find((f) => f.side === side);
      const validPrev = prevRaw && now - prevRaw.time < 260 ? prevRaw : null;
      const elapsedSec = validPrev ? Math.max(0.016, (now - validPrev.time) / 1000) : Math.max(0.016, dt);
      const instVx = validPrev ? (chosen.rawX - validPrev.x) / elapsedSec : 0;
      const instVy = validPrev ? (chosen.rawY - validPrev.y) / elapsedSec : 0;

      // Use instantaneous velocity immediately (no past inertia lag on direction reversal!)
      const rawVx = instVx;
      const rawVy = instVy;

      // Velocity prediction compensates for camera hardware/shutter delay (longer shutter in dark rooms)
      const predictSec = this.lowLightMode ? 0.21 : PREDICT_SEC;
      const maxPredict = this.lowLightMode ? 0.16 : MAX_PREDICT_OFFSET;
      const predDx = Math.max(-maxPredict, Math.min(maxPredict, rawVx * predictSec));
      const predDy = Math.max(-maxPredict, Math.min(maxPredict, rawVy * predictSec));

      const targetX = Math.max(0.01, Math.min(0.99, chosen.rawX + predDx));
      const targetY = Math.max(0.01, Math.min(0.99, chosen.rawY + predDy));

      const prevNormX = prevTracked ? prevTracked.normX : targetX;
      const prevNormY = prevTracked ? prevTracked.normY : targetY;
      const speed = Math.hypot(rawVx, rawVy);

      this.prevRawPos[side] = { x: chosen.rawX, y: chosen.rawY, time: now, vx: rawVx, vy: rawVy };

      nextFingers.push({
        id: sIdx,
        normX: targetX,
        normY: targetY,
        prevNormX,
        prevNormY,
        vx: rawVx,
        vy: rawVy,
        speed,
        side,
      });

      if (this.trailSparks.length < 30) {
        const px = targetX * viewW;
        const py = targetY * viewH;
        this.trailSparks.push({
          x: px + (Math.random() - 0.5) * 10,
          y: py + (Math.random() - 0.5) * 10,
          vx: (Math.random() - 0.5) * 45,
          vy: -20 - Math.random() * 40,
          alpha: 0.85,
          size: 3 + Math.random() * 3.5,
          color: side === 'left' ? '#00F0FF' : '#FFD700',
        });
      }
    }

    this.fingers = nextFingers;
  }

  public getLastUpdateMs(): number {
    return this.lastUpdateMs;
  }

  public drawTrailSparks(ctx: CanvasRenderingContext2D): void {
    for (const sp of this.trailSparks) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, sp.alpha);
      ctx.fillStyle = sp.color;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, sp.size, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  /**
   * Hardware-accelerated 50px+ neon ring marker (fallback generic cursor).
   */
  public drawFingerOrbs(ctx: CanvasRenderingContext2D, viewW: number, viewH: number): void {
    this.drawTrailSparks(ctx);

    const pulse = 1 + Math.sin(this.lastUpdateMs * 0.012) * 0.08;
    // Guaranteed minimum 50px diameter neon ring (25px radius) visible from 2 meters away
    const ringRadius = Math.max(25, Math.min(34, viewW * 0.025));

    for (const finger of this.fingers) {
      const x = finger.normX * viewW;
      const y = finger.normY * viewH;
      const isLeft = finger.side === 'left';

      const neonStroke = isLeft ? '#00F0FF' : '#FFD700';
      const softHalo = isLeft ? 'rgba(0, 240, 255, 0.28)' : 'rgba(255, 215, 0, 0.28)';

      ctx.save();

      // Fast translucent neon outer ring halo (no slow shadowBlur)
      ctx.strokeStyle = softHalo;
      ctx.lineWidth = 12;
      ctx.beginPath();
      ctx.arc(x, y, ringRadius * 1.15 * pulse, 0, Math.PI * 2);
      ctx.stroke();

      // Crisp 50px+ bright Neon Ring
      ctx.strokeStyle = neonStroke;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(x, y, ringRadius * pulse, 0, Math.PI * 2);
      ctx.stroke();

      // Crisp inner white highlight ring
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, ringRadius * 0.72 * pulse, 0, Math.PI * 2);
      ctx.stroke();

      // Solid bright center dot
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    }
  }
}
