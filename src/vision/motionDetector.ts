import { PlayerSide, SensitivityLevel } from '../types/game';
import { TrackedFinger } from './handTracker';

const GRID_W = 160;
const GRID_H = 90;

interface PointerSegment {
  prevX: number;
  prevY: number;
  currX: number;
  currY: number;
  strength: number;
  isTap: boolean;
  timestamp: number;
}

interface PendingTap {
  x: number;
  y: number;
  timestamp: number;
  consumed: boolean;
}

export class MotionDetector {
  private offscreenCanvas: HTMLCanvasElement;
  private offscreenCtx: CanvasRenderingContext2D;
  private prevLuma: Float32Array | null = null;
  private lumaBufferA: Float32Array;
  private lumaBufferB: Float32Array;
  private useBufferA = true;
  private motionGrid: Float32Array;
  private pointerSegments: PointerSegment[] = [];
  private lastPointerPos: { x: number; y: number; time: number; isDown: boolean } | null = null;
  private pendingTaps: PendingTap[] = [];
  private trackedFingers: TrackedFinger[] = [];
  private handTrackingActive: boolean = false;
  private sensitivity: SensitivityLevel = 'medium';
  private lastPixelDiffMs: number = 0;
  private pixelDiffIntervalMs: number = 90;

  constructor() {
    this.offscreenCanvas = document.createElement('canvas');
    this.offscreenCanvas.width = GRID_W;
    this.offscreenCanvas.height = GRID_H;
    const ctx = this.offscreenCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('Could not initialize 2D context for motion detection');
    }
    this.offscreenCtx = ctx;
    this.lumaBufferA = new Float32Array(GRID_W * GRID_H);
    this.lumaBufferB = new Float32Array(GRID_W * GRID_H);
    this.motionGrid = new Float32Array(GRID_W * GRID_H);
  }

  public setSensitivity(level: SensitivityLevel): void {
    this.sensitivity = level;
  }

  public setHandTrackingActive(active: boolean): void {
    this.handTrackingActive = active;
  }

  public isHandTrackingActive(): boolean {
    return this.handTrackingActive;
  }

  public setTrackedFingers(fingers: TrackedFinger[]): void {
    this.trackedFingers = fingers;
  }

  public reset(): void {
    this.prevLuma = null;
    this.motionGrid.fill(0);
    this.pointerSegments = [];
    this.pendingTaps = [];
    this.lastPointerPos = null;
    this.trackedFingers = [];
  }

  /**
   * Injects manual pointer/touch motion with previous-to-current path segment
   * and records explicit taps (onPointerDown) separately from passive hover moves.
   */
  public addPointerImpulse(
    normX: number,
    normY: number,
    strength: number = 1.0,
    isTap: boolean = false
  ): void {
    const x = Math.max(0, Math.min(1, normX));
    const y = Math.max(0, Math.min(1, normY));
    const now = performance.now();

    const prevX =
      this.lastPointerPos && now - this.lastPointerPos.time < 250
        ? this.lastPointerPos.x
        : x;
    const prevY =
      this.lastPointerPos && now - this.lastPointerPos.time < 250
        ? this.lastPointerPos.y
        : y;

    this.pointerSegments.push({
      prevX,
      prevY,
      currX: x,
      currY: y,
      strength,
      isTap,
      timestamp: now,
    });
    this.lastPointerPos = { x, y, time: now, isDown: isTap };

    if (isTap) {
      this.pendingTaps.push({ x, y, timestamp: now, consumed: false });
    }
  }

  private getThreshold(): number {
    switch (this.sensitivity) {
      case 'high':
        return 14;
      case 'low':
        return 30;
      case 'medium':
      default:
        return 20;
    }
  }

  private segmentIntersectsEllipse(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    cx: number,
    cy: number,
    rx: number,
    ry: number
  ): boolean {
    if (rx <= 0 || ry <= 0) return false;
    const axp = (ax - cx) / rx;
    const ayp = (ay - cy) / ry;
    const bxp = (bx - cx) / rx;
    const byp = (by - cy) / ry;

    const abx = bxp - axp;
    const aby = byp - ayp;
    const lenSq = abx * abx + aby * aby;

    let t = 0;
    if (lenSq > 1e-8) {
      t = Math.max(0, Math.min(1, -(axp * abx + ayp * aby) / lenSq));
    }

    const closestX = axp + t * abx;
    const closestY = ayp + t * aby;
    return closestX * closestX + closestY * closestY <= 1;
  }

  /**
   * Returns the primary hand position (MediaPipe palm center or active pointer) on a player's half.
   */
  public getPrimaryHandPos(side: PlayerSide): { normX: number; normY: number } | null {
    const hand = this.trackedFingers.find((f) => f.side === side);
    if (hand) {
      return { normX: hand.normX, normY: hand.normY };
    }

    if (this.lastPointerPos && performance.now() - this.lastPointerPos.time < 2500) {
      const pSide: PlayerSide = this.lastPointerPos.x < 0.5 ? 'left' : 'right';
      if (pSide === side) {
        return { normX: this.lastPointerPos.x, normY: this.lastPointerPos.y };
      }
    }

    return null;
  }

  public getPointerFallbackPositions(): Partial<Record<PlayerSide, { normX: number; normY: number }>> {
    if (!this.lastPointerPos || performance.now() - this.lastPointerPos.time > 1800) {
      return {};
    }
    const side: PlayerSide = this.lastPointerPos.x < 0.5 ? 'left' : 'right';
    return {
      [side]: { normX: this.lastPointerPos.x, normY: this.lastPointerPos.y },
    };
  }

  /**
   * Returns true if the player intentionally clicked/tapped inside the ellipse (mouse/touch)
   * OR moved their tracked MediaPipe hand into the ellipse. Ignores passive mouse hover!
   */
  public checkIntentionalSelect(
    side: PlayerSide,
    normX: number,
    normY: number,
    normRadiusX: number,
    normRadiusY: number
  ): { hit: boolean; viaHand: boolean } {
    const now = performance.now();

    // 1. Explicit pointer click / touch tap (consumes tap so one click hits at most one item)
    for (const tap of this.pendingTaps) {
      if (tap.consumed || now - tap.timestamp > 220) continue;
      const tapSide: PlayerSide = tap.x < 0.5 ? 'left' : 'right';
      if (tapSide !== side) continue;
      const dx = (tap.x - normX) / Math.max(0.001, normRadiusX);
      const dy = (tap.y - normY) / Math.max(0.001, normRadiusY);
      if (dx * dx + dy * dy <= 1) {
        tap.consumed = true;
        return { hit: true, viaHand: false };
      }
    }

    // 2. Tracked MediaPipe hand (palm center touching/sweeping the item)
    for (const finger of this.trackedFingers) {
      if (finger.side !== side) continue;
      if (
        this.segmentIntersectsEllipse(
          finger.prevNormX,
          finger.prevNormY,
          finger.normX,
          finger.normY,
          normX,
          normY,
          normRadiusX,
          normRadiusY
        )
      ) {
        return { hit: true, viaHand: true };
      }
    }

    return { hit: false, viaHand: false };
  }

  /**
   * Updates pointer buffers and (ONLY when MediaPipe hand tracking is NOT active)
   * updates the pixel-diff fallback motion grid.
   */
  public update(video: HTMLVideoElement | null, viewW: number = 16, viewH: number = 9): void {
    const now = performance.now();

    // Clear stale pointer segments & pending taps
    if (this.pointerSegments.length > 0) {
      this.pointerSegments = this.pointerSegments.filter((s) => now - s.timestamp < 85);
    }
    if (this.pendingTaps.length > 0) {
      this.pendingTaps = this.pendingTaps.filter((t) => !t.consumed && now - t.timestamp < 220);
    }

    // CRITICAL: When MediaPipe Hand Tracking is active, NEVER run pixel-diff fallback!
    // Otherwise background light flicker / camera noise causes objects to trigger by themselves.
    if (this.handTrackingActive) {
      this.motionGrid.fill(0);
      this.prevLuma = null;
      return;
    }

    for (let i = 0; i < this.motionGrid.length; i++) {
      this.motionGrid[i] *= 0.42;
    }

    if (
      now - this.lastPixelDiffMs >= this.pixelDiffIntervalMs &&
      video &&
      video.readyState >= 2 &&
      video.videoWidth > 0 &&
      video.videoHeight > 0
    ) {
      this.lastPixelDiffMs = now;
      const videoAspect = video.videoWidth / video.videoHeight;
      const viewAspect = viewW / Math.max(1, viewH);

      let sx = 0;
      let sy = 0;
      let sw = video.videoWidth;
      let sh = video.videoHeight;

      if (viewAspect > videoAspect) {
        sh = video.videoWidth / viewAspect;
        sy = (video.videoHeight - sh) / 2;
      } else {
        sw = video.videoHeight * viewAspect;
        sx = (video.videoWidth - sw) / 2;
      }

      this.offscreenCtx.save();
      this.offscreenCtx.translate(GRID_W, 0);
      this.offscreenCtx.scale(-1, 1);
      this.offscreenCtx.drawImage(video, sx, sy, sw, sh, 0, 0, GRID_W, GRID_H);
      this.offscreenCtx.restore();

      const imageData = this.offscreenCtx.getImageData(0, 0, GRID_W, GRID_H).data;
      const currentLuma = this.useBufferA ? this.lumaBufferA : this.lumaBufferB;
      this.useBufferA = !this.useBufferA;
      const threshold = this.getThreshold();

      for (let i = 0; i < GRID_W * GRID_H; i++) {
        const p = i * 4;
        const luma = 0.299 * imageData[p] + 0.587 * imageData[p + 1] + 0.114 * imageData[p + 2];
        currentLuma[i] = luma;

        if (this.prevLuma) {
          const diff = Math.abs(luma - this.prevLuma[i]);
          if (diff > threshold) {
            const intensity = Math.min(1, (diff - threshold) / 34);
            this.motionGrid[i] = Math.max(this.motionGrid[i], intensity);
          }
        }
      }

      this.prevLuma = currentLuma;
    }
  }

  /**
   * Continuous frame-to-frame sweep collision against an elliptical target region.
   * When MediaPipe is active, STRICTLY checks tracked player palms + pointer (NEVER camera flicker!).
   */
  public getRegionMotion(normX: number, normY: number, normRadiusX: number, normRadiusY: number): number {
    // 1. Continuous path sweep for MediaPipe tracked palms (Landmark 9)
    for (const finger of this.trackedFingers) {
      if (
        this.segmentIntersectsEllipse(
          finger.prevNormX,
          finger.prevNormY,
          finger.normX,
          finger.normY,
          normX,
          normY,
          normRadiusX,
          normRadiusY
        )
      ) {
        return 1.0;
      }
    }

    // 2. Continuous path sweep + active pointer contact for pointer/mouse/touch input
    if (this.lastPointerPos && performance.now() - this.lastPointerPos.time < 120) {
      const dx = (this.lastPointerPos.x - normX) / Math.max(0.001, normRadiusX);
      const dy = (this.lastPointerPos.y - normY) / Math.max(0.001, normRadiusY);
      if (dx * dx + dy * dy <= 1) {
        return 0.95;
      }
    }

    for (const seg of this.pointerSegments) {
      if (
        this.segmentIntersectsEllipse(
          seg.prevX,
          seg.prevY,
          seg.currX,
          seg.currY,
          normX,
          normY,
          normRadiusX,
          normRadiusY
        )
      ) {
        return 0.95;
      }
    }

    // 3. Pixel-diff grid fallback ONLY when MediaPipe is unavailable/errored
    if (this.handTrackingActive) {
      return 0;
    }

    const minX = Math.max(0, Math.floor((normX - normRadiusX) * GRID_W));
    const maxX = Math.min(GRID_W - 1, Math.ceil((normX + normRadiusX) * GRID_W));
    const minY = Math.max(0, Math.floor((normY - normRadiusY) * GRID_H));
    const maxY = Math.min(GRID_H - 1, Math.ceil((normY + normRadiusY) * GRID_H));

    let activeSum = 0;
    let peakVal = 0;
    let totalCount = 0;

    for (let gy = minY; gy <= maxY; gy++) {
      const ny = (gy + 0.5) / GRID_H;
      const dy = (ny - normY) / normRadiusY;
      for (let gx = minX; gx <= maxX; gx++) {
        const nx = (gx + 0.5) / GRID_W;
        const dx = (nx - normX) / normRadiusX;
        if (dx * dx + dy * dy <= 1) {
          totalCount++;
          const val = this.motionGrid[gy * GRID_W + gx];
          if (val > 0.25) {
            activeSum += val;
            if (val > peakVal) peakVal = val;
          }
        }
      }
    }

    if (totalCount === 0) return 0;
    return Math.max(activeSum / totalCount, peakVal * 0.55);
  }

  /**
   * Returns overall hand motion energy (0..1+) in the left or right half of the screen.
   * When MediaPipe is active, strictly reflects actual player hand velocity + pointer motion.
   */
  public getHalfMotion(side: 'left' | 'right'): number {
    let fingerBoost = 0;
    for (const finger of this.trackedFingers) {
      if (finger.side === side && finger.speed > 0.12) {
        fingerBoost = Math.max(fingerBoost, Math.min(0.45, (finger.speed - 0.12) * 0.18));
      }
    }

    let pointerBoost = 0;
    for (const seg of this.pointerSegments) {
      const segSide: PlayerSide = seg.currX < 0.5 ? 'left' : 'right';
      if (segSide === side) {
        const dist = Math.hypot(seg.currX - seg.prevX, seg.currY - seg.prevY);
        if (dist > 0.004) {
          pointerBoost = Math.max(pointerBoost, Math.min(0.45, dist * 8));
        }
      }
    }

    if (this.handTrackingActive) {
      return Math.max(fingerBoost, pointerBoost);
    }

    const startX = side === 'left' ? 0 : Math.floor(GRID_W / 2);
    const endX = side === 'left' ? Math.floor(GRID_W / 2) : GRID_W;

    let sum = 0;
    let count = 0;
    const startY = Math.floor(GRID_H * 0.14);

    for (let gy = startY; gy < GRID_H; gy++) {
      for (let gx = startX; gx < endX; gx++) {
        const val = this.motionGrid[gy * GRID_W + gx];
        if (val > 0.28) {
          sum += val;
        }
        count++;
      }
    }

    const gridEnergy = count > 0 ? sum / count : 0;
    return Math.max(gridEnergy, fingerBoost, pointerBoost);
  }

  /**
   * Measures vigorous hand-waving velocity & energy (0..1.6) for rapid-fire Duel attacks.
   * When MediaPipe is active, strictly uses tracked palm velocity + pointer velocity (zero camera noise).
   */
  public getHalfSpeedScore(side: 'left' | 'right'): number {
    let handScore = 0;
    for (const finger of this.trackedFingers) {
      if (finger.side === side && finger.speed > 0.15) {
        handScore += Math.min(1.4, (finger.speed - 0.15) * 1.15);
      }
    }

    let pointerScore = 0;
    for (const seg of this.pointerSegments) {
      const segSide: PlayerSide = seg.currX < 0.5 ? 'left' : 'right';
      if (segSide === side) {
        const dist = Math.hypot(seg.currX - seg.prevX, seg.currY - seg.prevY);
        if (dist > 0.004) {
          pointerScore = Math.max(pointerScore, Math.min(1.4, dist * 18));
        }
      }
    }

    if (this.handTrackingActive) {
      return Math.min(1.6, Math.max(handScore, pointerScore));
    }

    const startX = side === 'left' ? 0 : Math.floor(GRID_W / 2);
    const endX = side === 'left' ? Math.floor(GRID_W / 2) : GRID_W;
    const startY = Math.floor(GRID_H * 0.14);

    let sum = 0;
    let activeCells = 0;
    let count = 0;
    for (let gy = startY; gy < GRID_H; gy++) {
      for (let gx = startX; gx < endX; gx++) {
        const val = this.motionGrid[gy * GRID_W + gx];
        if (val > 0.28) {
          sum += val;
          activeCells++;
        }
        count++;
      }
    }

    const gridRatio = count > 0 ? (sum / count) * 3.8 + (activeCells / count) * 1.1 : 0;
    return Math.min(1.6, Math.max(handScore, pointerScore, gridRatio));
  }

  public drawMotionFeedback(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    // Only draw fallback pixel-diff dots when MediaPipe isn't active at all
    if (this.handTrackingActive || this.trackedFingers.length > 0) return;

    const cellW = width / GRID_W;
    const cellH = height / GRID_H;
    const maxAlpha = 0.34;

    ctx.save();
    for (let gy = 0; gy < GRID_H; gy += 2) {
      for (let gx = 0; gx < GRID_W; gx += 2) {
        const val = this.motionGrid[gy * GRID_W + gx];
        if (val > 0.3) {
          const isLeft = gx < GRID_W / 2;
          const alpha = Math.min(maxAlpha, val * maxAlpha);
          ctx.fillStyle = isLeft
            ? `rgba(56, 189, 248, ${alpha})`
            : `rgba(251, 191, 36, ${alpha})`;
          ctx.beginPath();
          ctx.arc((gx + 1) * cellW, (gy + 1) * cellH, Math.max(4, cellW * 1.1), 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    ctx.restore();
  }
}
