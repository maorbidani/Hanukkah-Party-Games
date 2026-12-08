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
  private lastPixelDiffMs: number = -1000;
  private lastLoopMs: number = 0;
  private pixelDiffIntervalMs: number = 75;
  private lowLightMode: boolean = false;
  private prevMeanLuma: number | null = null;
  private lastFingerSeenAt: Record<PlayerSide, number> = { left: 0, right: 0 };
  private lowLightCentroid: Record<
    PlayerSide,
    {
      normX: number;
      normY: number;
      prevNormX: number;
      prevNormY: number;
      rawX: number;
      rawY: number;
      vx: number;
      vy: number;
      time: number;
    } | null
  > = { left: null, right: null };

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

  public setLowLightMode(enabled: boolean): void {
    this.lowLightMode = enabled;
    if (!enabled) {
      this.prevMeanLuma = null;
      this.lowLightCentroid = { left: null, right: null };
    }
  }

  public isLowLightMode(): boolean {
    return this.lowLightMode;
  }

  public setHandTrackingActive(active: boolean): void {
    this.handTrackingActive = active;
  }

  public isHandTrackingActive(): boolean {
    return this.handTrackingActive;
  }

  public setTrackedFingers(fingers: TrackedFinger[]): void {
    this.trackedFingers = fingers;
    if (fingers.length > 0) {
      const now = performance.now();
      for (const f of fingers) {
        this.lastFingerSeenAt[f.side] = now;
      }
    }
  }

  private isSideFallbackActive(side: PlayerSide, now: number = performance.now()): boolean {
    if (!this.handTrackingActive) {
      return true;
    }
    if (!this.lowLightMode) {
      return false;
    }
    for (const f of this.trackedFingers) {
      if (f.side === side) {
        return false;
      }
    }
    const lastSeen = this.lastFingerSeenAt[side];
    return lastSeen === 0 || now - lastSeen >= 75;
  }

  public reset(): void {
    this.prevLuma = null;
    this.prevMeanLuma = null;
    this.motionGrid.fill(0);
    this.pointerSegments = [];
    this.pendingTaps = [];
    this.lastPointerPos = null;
    this.trackedFingers = [];
    this.lastFingerSeenAt = { left: 0, right: 0 };
    this.lowLightCentroid = { left: null, right: null };
    this.lastPixelDiffMs = -1000;
    this.lastLoopMs = 0;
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
   * Returns the primary hand position (MediaPipe palm center, active pointer, or dark-mode motion centroid) on a player's half.
   */
  public getPrimaryHandPos(side: PlayerSide): { normX: number; normY: number } | null {
    const hand = this.trackedFingers.find((f) => f.side === side);
    if (hand) {
      return { normX: hand.normX, normY: hand.normY };
    }

    const now = performance.now();
    if (this.lastPointerPos && now - this.lastPointerPos.time < 2500) {
      const pSide: PlayerSide = this.lastPointerPos.x < 0.5 ? 'left' : 'right';
      if (pSide === side) {
        return { normX: this.lastPointerPos.x, normY: this.lastPointerPos.y };
      }
    }

    if (this.lowLightMode && this.isSideFallbackActive(side, now)) {
      const centroid = this.lowLightCentroid[side];
      if (centroid && now - centroid.time < 260) {
        return { normX: centroid.normX, normY: centroid.normY };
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

  public getActiveFallbackPositions(): Partial<Record<PlayerSide, { normX: number; normY: number }>> {
    const now = performance.now();
    const res = this.getPointerFallbackPositions();

    if (this.lowLightMode) {
      (['left', 'right'] as PlayerSide[]).forEach((side) => {
        if (res[side]) return;
        if (!this.isSideFallbackActive(side, now)) return;
        const centroid = this.lowLightCentroid[side];
        if (centroid && now - centroid.time < 260) {
          res[side] = { normX: centroid.normX, normY: centroid.normY };
        }
      });
    }

    return res;
  }

  /**
   * Returns true if the player intentionally clicked/tapped inside the ellipse (mouse/touch)
   * OR moved their tracked hand (MediaPipe or low-light motion centroid) into the ellipse.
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

    // 3. Low-light motion centroid fallback when MediaPipe cannot see fingers in darkness
    if (this.lowLightMode && this.isSideFallbackActive(side, now)) {
      const centroid = this.lowLightCentroid[side];
      if (
        centroid &&
        now - centroid.time < 260 &&
        this.segmentIntersectsEllipse(
          centroid.prevNormX,
          centroid.prevNormY,
          centroid.normX,
          centroid.normY,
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
   * Updates pointer buffers and runs pixel-diff fallback when MediaPipe is off
   * OR in Projector/Dark Mode (~18ms zero-lag sampling + velocity prediction + fresh-delta centroids).
   */
  public update(video: HTMLVideoElement | null, viewW: number = 16, viewH: number = 9): void {
    const now = performance.now();
    const loopDt = this.lastLoopMs > 0 ? Math.min(0.05, Math.max(0.004, (now - this.lastLoopMs) / 1000)) : 0.016;
    this.lastLoopMs = now;

    // Clear stale pointer segments & pending taps
    if (this.pointerSegments.length > 0) {
      this.pointerSegments = this.pointerSegments.filter((s) => now - s.timestamp < 85);
    }
    if (this.pendingTaps.length > 0) {
      this.pendingTaps = this.pendingTaps.filter((t) => !t.consumed && now - t.timestamp < 220);
    }

    // Expire stale dark-mode centroids cleanly and smoothly project between diff frames for zero stall
    (['left', 'right'] as PlayerSide[]).forEach((side) => {
      const c = this.lowLightCentroid[side];
      if (!c) return;
      if (now - c.time > 280) {
        this.lowLightCentroid[side] = null;
        return;
      }
      if (this.lowLightMode && Math.hypot(c.vx, c.vy) > 0.06) {
        c.prevNormX = c.normX;
        c.prevNormY = c.normY;
        c.normX = Math.max(0.02, Math.min(0.98, c.normX + c.vx * loopDt * 0.9));
        c.normY = Math.max(0.06, Math.min(0.96, c.normY + c.vy * loopDt * 0.9));
        c.vx *= 0.92;
        c.vy *= 0.92;
      }
    });

    const leftFallback = this.isSideFallbackActive('left', now);
    const rightFallback = this.isSideFallbackActive('right', now);

    // Outside low-light mode, if MediaPipe is active on both sides, clear everything immediately.
    // Inside low-light mode, keep prevLuma warm at 30ms cadence so handover is instant (zero cold-start lag).
    if (!leftFallback && !rightFallback && !this.lowLightMode) {
      this.motionGrid.fill(0);
      this.prevLuma = null;
      this.prevMeanLuma = null;
      this.lowLightCentroid = { left: null, right: null };
      return;
    }

    const decayFactor = this.lowLightMode ? 0.16 : 0.42;
    for (let i = 0; i < this.motionGrid.length; i++) {
      this.motionGrid[i] *= decayFactor;
    }

    const effectiveInterval = this.lowLightMode
      ? leftFallback || rightFallback
        ? 18
        : 32
      : this.pixelDiffIntervalMs;

    if (
      (this.prevLuma === null || now - this.lastPixelDiffMs >= effectiveInterval) &&
      video &&
      video.readyState >= 2 &&
      video.videoWidth > 0 &&
      video.videoHeight > 0
    ) {
      const prevDiffMs = this.lastPixelDiffMs;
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
      const totalPixels = GRID_W * GRID_H;

      let lumaSum = 0;
      for (let i = 0; i < totalPixels; i++) {
        const p = i * 4;
        const luma = 0.299 * imageData[p] + 0.587 * imageData[p + 1] + 0.114 * imageData[p + 2];
        currentLuma[i] = luma;
        lumaSum += luma;
      }

      const currMean = lumaSum / totalPixels;

      if (this.prevLuma && (leftFallback || rightFallback)) {
        // Subtract uniform whole-frame illumination jump caused by projector screen brightness changes
        const globalShift =
          this.lowLightMode && this.prevMeanLuma !== null ? currMean - this.prevMeanLuma : 0;
        const gain =
          this.lowLightMode && currMean < 95 ? Math.min(2.6, 105 / Math.max(15, currMean)) : 1.0;

        let leftSumX = 0;
        let leftSumY = 0;
        let leftWeight = 0;
        let leftActive = 0;

        let rightSumX = 0;
        let rightSumY = 0;
        let rightWeight = 0;
        let rightActive = 0;

        const minCentroidY = Math.floor(GRID_H * 0.08);
        const halfW = GRID_W / 2;

        for (let gy = 0; gy < GRID_H; gy++) {
          for (let gx = 0; gx < GRID_W; gx++) {
            const idx = gy * GRID_W + gx;
            let rawDiff = Math.abs(currentLuma[idx] - this.prevLuma[idx] - globalShift);
            if (this.lowLightMode && rawDiff < 3.5) {
              rawDiff = 0;
            }
            const diff = rawDiff * gain;
            let freshIntensity = 0;
            if (diff > threshold) {
              freshIntensity = Math.min(1, (diff - threshold) / 34);
              this.motionGrid[idx] = Math.max(this.motionGrid[idx], freshIntensity);
            }

            // Compute dark-mode centroid strictly from CURRENT frame delta so trail ghosts never drag behind!
            if (this.lowLightMode && gy >= minCentroidY && freshIntensity > 0.22) {
              const nx = (gx + 0.5) / GRID_W;
              const ny = (gy + 0.5) / GRID_H;
              if (gx < halfW) {
                if (leftFallback) {
                  leftSumX += nx * freshIntensity;
                  leftSumY += ny * freshIntensity;
                  leftWeight += freshIntensity;
                  leftActive++;
                }
              } else if (rightFallback) {
                rightSumX += nx * freshIntensity;
                rightSumY += ny * freshIntensity;
                rightWeight += freshIntensity;
                rightActive++;
              }
            }
          }
        }

        if (this.lowLightMode) {
          const updateSideCentroid = (
            side: PlayerSide,
            fallbackOn: boolean,
            activeCount: number,
            sumX: number,
            sumY: number,
            weight: number
          ) => {
            if (!fallbackOn) {
              this.lowLightCentroid[side] = null;
              return;
            }
            if (activeCount < 4 || weight <= 0) return;

            const rawX = sumX / weight;
            const rawY = sumY / weight;
            const prev = this.lowLightCentroid[side];
            const validPrev = prev && now - prev.time < 240 ? prev : null;
            const dtDiff = validPrev && prevDiffMs > 0 ? Math.max(0.016, (now - validPrev.time) / 1000) : 0.032;

            const vx = validPrev ? (rawX - validPrev.rawX) / dtDiff : 0;
            const vy = validPrev ? (rawY - validPrev.rawY) / dtDiff : 0;

            // Minimal responsive filtering when slow; immediate snap when moving fast + velocity lead prediction
            const moveDist = validPrev ? Math.hypot(rawX - validPrev.rawX, rawY - validPrev.rawY) : 1;
            const blendNew = moveDist > 0.035 ? 1.0 : 0.88;
            const filteredX = validPrev ? validPrev.rawX * (1 - blendNew) + rawX * blendNew : rawX;
            const filteredY = validPrev ? validPrev.rawY * (1 - blendNew) + rawY * blendNew : rawY;

            const leadSec = 0.065;
            const predDx = Math.max(-0.095, Math.min(0.095, vx * leadSec));
            const predDy = Math.max(-0.095, Math.min(0.095, vy * leadSec));
            const targetX = Math.max(0.02, Math.min(0.98, filteredX + predDx));
            const targetY = Math.max(0.06, Math.min(0.96, filteredY + predDy));

            this.lowLightCentroid[side] = {
              normX: targetX,
              normY: targetY,
              prevNormX: validPrev ? validPrev.normX : targetX,
              prevNormY: validPrev ? validPrev.normY : targetY,
              rawX: filteredX,
              rawY: filteredY,
              vx,
              vy,
              time: now,
            };
          };

          updateSideCentroid('left', leftFallback, leftActive, leftSumX, leftSumY, leftWeight);
          updateSideCentroid('right', rightFallback, rightActive, rightSumX, rightSumY, rightWeight);
        }
      }

      this.prevLuma = currentLuma;
      this.prevMeanLuma = currMean;
    }
  }

  /**
   * Continuous frame-to-frame sweep collision against an elliptical target region.
   * Prefers MediaPipe palms + pointer; falls back to clustered anti-flicker pixel motion when needed.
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

    // 3. Pixel-diff grid fallback when MediaPipe is off OR in low-light fallback on this side
    const side: PlayerSide = normX < 0.5 ? 'left' : 'right';
    if (!this.isSideFallbackActive(side)) {
      return 0;
    }

    const minX = Math.max(0, Math.floor((normX - normRadiusX) * GRID_W));
    const maxX = Math.min(GRID_W - 1, Math.ceil((normX + normRadiusX) * GRID_W));
    const minY = Math.max(0, Math.floor((normY - normRadiusY) * GRID_H));
    const maxY = Math.min(GRID_H - 1, Math.ceil((normY + normRadiusY) * GRID_H));

    let activeSum = 0;
    let peakVal = 0;
    let activeCells = 0;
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
            activeCells++;
            if (val > peakVal) peakVal = val;
          }
        }
      }
    }

    if (totalCount === 0) return 0;
    if (this.lowLightMode && activeCells < 3) return 0;
    return Math.max(activeSum / totalCount, peakVal * 0.55);
  }

  /**
   * Returns overall hand motion energy (0..1+) in the left or right half of the screen.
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

    if (!this.isSideFallbackActive(side)) {
      return Math.max(fingerBoost, pointerBoost);
    }

    const startX = side === 'left' ? 0 : Math.floor(GRID_W / 2);
    const endX = side === 'left' ? Math.floor(GRID_W / 2) : GRID_W;

    let sum = 0;
    let activeCells = 0;
    let count = 0;
    const startY = Math.floor(GRID_H * 0.14);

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

    const gridEnergy =
      count > 0 && (!this.lowLightMode || activeCells >= 4) ? sum / count : 0;
    return Math.max(gridEnergy, fingerBoost, pointerBoost);
  }

  /**
   * Measures vigorous hand-waving velocity & energy (0..1.6) for rapid-fire Duel attacks.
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

    if (!this.isSideFallbackActive(side)) {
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

    const gridRatio =
      count > 0 && (!this.lowLightMode || activeCells >= 4)
        ? (sum / count) * 3.8 + (activeCells / count) * 1.1
        : 0;
    return Math.min(1.6, Math.max(handScore, pointerScore, gridRatio));
  }

  public drawMotionFeedback(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    const leftActive = this.isSideFallbackActive('left');
    const rightActive = this.isSideFallbackActive('right');
    if (!leftActive && !rightActive) return;

    const cellW = width / GRID_W;
    const cellH = height / GRID_H;
    const maxAlpha = 0.34;

    ctx.save();
    for (let gy = 0; gy < GRID_H; gy += 2) {
      for (let gx = 0; gx < GRID_W; gx += 2) {
        const isLeft = gx < GRID_W / 2;
        if ((isLeft && !leftActive) || (!isLeft && !rightActive)) continue;
        const val = this.motionGrid[gy * GRID_W + gx];
        if (val > 0.3) {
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
