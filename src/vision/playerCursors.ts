import { GameMode, PlayerSide } from '../types/game';
import { TrackedFinger } from './handTracker';

export interface PlayerCursorVisualState {
  eatFlash?: Partial<Record<PlayerSide, number>>;
  duelHeld?: Partial<Record<PlayerSide, { charged: boolean; progress: number }>>;
  hanukkiahHolding?: Partial<Record<PlayerSide, boolean>>;
}

export interface CursorPoint {
  side: PlayerSide;
  x: number;
  y: number;
}

const LEFT_ACCENT = '#00F0FF';
const RIGHT_ACCENT = '#FFD700';

export function drawGameCursors(
  ctx: CanvasRenderingContext2D,
  cursors: CursorPoint[],
  viewW: number,
  viewH: number,
  mode: GameMode,
  isGameplayActive: boolean,
  nowMs: number,
  state?: PlayerCursorVisualState
): void {
  // Maccabees (Shield) and Sword (Maccabee Blade) draw their own weapon directly on the palm during active play.
  if (isGameplayActive && (mode === 'maccabees' || mode === 'sword')) {
    return;
  }

  const baseRadius = Math.max(26, Math.min(38, Math.min(viewW, viewH) * 0.055));

  for (const c of cursors) {
    const accent = c.side === 'left' ? LEFT_ACCENT : RIGHT_ACCENT;
    const halo = c.side === 'left' ? 'rgba(0, 240, 255, 0.25)' : 'rgba(255, 215, 0, 0.25)';

    ctx.save();
    ctx.translate(c.x, c.y);

    if (mode === 'sufganiyot') {
      const eatVal = state?.eatFlash?.[c.side] ?? 0;
      drawChompingMouth(ctx, baseRadius, accent, halo, nowMs, eatVal);
    } else if (mode === 'hanukkiah') {
      const holding = Boolean(state?.hanukkiahHolding?.[c.side]);
      if (holding) {
        ctx.translate(0, baseRadius * 0.28);
      }
      drawCartoonHand(ctx, baseRadius, accent, halo, holding ? 'grip' : 'open', c.side);
    } else if (mode === 'duel') {
      const held = state?.duelHeld?.[c.side];
      if (held) {
        ctx.translate(0, baseRadius * 0.38);
      }
      drawCartoonHand(
        ctx,
        baseRadius,
        held?.charged ? '#4ADE80' : accent,
        held?.charged ? 'rgba(74, 222, 128, 0.32)' : halo,
        held ? 'grip' : 'open',
        c.side
      );
    } else if (mode === 'coins') {
      drawCartoonHand(ctx, baseRadius, accent, halo, 'coins', c.side);
    } else if (mode === 'dreidel') {
      drawSpinHand(ctx, baseRadius, accent, halo, nowMs, c.side);
    } else if (mode === 'sugarwar') {
      drawSugarHand(ctx, baseRadius, accent, halo, nowMs, c.side);
    } else if (mode === 'simon') {
      drawPointingHand(ctx, baseRadius, accent, halo, nowMs, c.side);
    } else if (mode === 'hanukkahhunt') {
      drawMagnifyingGlass(ctx, baseRadius, accent, halo, c.side);
    } else if (mode === 'maccabees') {
      drawMiniShieldCursor(ctx, baseRadius, accent, halo);
    } else if (mode === 'sword') {
      drawMiniSwordCursor(ctx, baseRadius, accent, halo);
    }

    ctx.restore();
  }
}

export function buildCursorList(
  fingers: TrackedFinger[],
  pointerFallback: Partial<Record<PlayerSide, { normX: number; normY: number } | null>>,
  viewW: number,
  viewH: number
): CursorPoint[] {
  const result: CursorPoint[] = [];
  const seenSides = new Set<PlayerSide>();

  for (const f of fingers) {
    if (seenSides.has(f.side)) continue;
    seenSides.add(f.side);
    result.push({
      side: f.side,
      x: f.normX * viewW,
      y: f.normY * viewH,
    });
  }

  (['left', 'right'] as PlayerSide[]).forEach((side) => {
    if (seenSides.has(side)) return;
    const fallback = pointerFallback[side];
    if (fallback) {
      result.push({
        side,
        x: fallback.normX * viewW,
        y: fallback.normY * viewH,
      });
    }
  });

  return result;
}

/**
 * Crisp animated eating mouth for Sufganiyot game ("פה שאוכל").
 */
function drawChompingMouth(
  ctx: CanvasRenderingContext2D,
  r: number,
  accent: string,
  halo: string,
  nowMs: number,
  eatFlash: number
): void {
  // Idle playful chomp oscillation + dramatic snap shut when eating a donut
  const idleOpen = 0.62 + Math.sin(nowMs * 0.011) * 0.28;
  const openAmt = eatFlash > 0.05 ? Math.max(0.08, 1 - Math.sin(eatFlash * Math.PI) * 0.92) : idleOpen;

  const w = r * 1.25;
  const jawH = r * (0.34 + openAmt * 0.62);

  // Player-color outer ring aura so Left vs Right stays crystal clear
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.ellipse(0, 0, w * 1.18, r * 1.16, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = accent;
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  ctx.ellipse(0, 0, w * 1.12, r * 1.08, 0, 0, Math.PI * 2);
  ctx.stroke();

  // Dark inner mouth cavity
  ctx.fillStyle = '#4C0519';
  ctx.beginPath();
  ctx.ellipse(0, 0, w * 0.88, jawH, 0, 0, Math.PI * 2);
  ctx.fill();

  // Cute pink tongue inside lower cavity
  if (openAmt > 0.28) {
    ctx.fillStyle = '#FB7185';
    ctx.beginPath();
    ctx.ellipse(0, jawH * 0.48, w * 0.46, jawH * 0.42, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // Upper & lower bright white teeth
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(0, 0, w * 0.84, jawH * 0.94, 0, 0, Math.PI * 2);
  ctx.clip();

  const toothH = Math.max(5, r * 0.25);
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.roundRect(-w * 0.68, -jawH - 2, w * 1.36, toothH + 4, 4);
  ctx.fill();

  ctx.beginPath();
  ctx.roundRect(-w * 0.62, jawH - toothH - 1, w * 1.24, toothH + 4, 4);
  ctx.fill();

  // Subtle tooth divider lines
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 1.5;
  for (let tx = -w * 0.35; tx <= w * 0.35; tx += w * 0.35) {
    ctx.beginPath();
    ctx.moveTo(tx, -jawH);
    ctx.lineTo(tx, -jawH + toothH);
    ctx.moveTo(tx, jawH);
    ctx.lineTo(tx, jawH - toothH);
    ctx.stroke();
  }
  ctx.restore();

  // Plump outer red cartoon lips
  ctx.strokeStyle = '#E11D48';
  ctx.lineWidth = Math.max(5.5, r * 0.22);
  ctx.lineJoin = 'round';
  ctx.beginPath();
  // Upper lip cupid bow
  ctx.moveTo(-w * 0.94, 0);
  ctx.quadraticCurveTo(-w * 0.48, -jawH * 1.24, 0, -jawH * 0.95);
  ctx.quadraticCurveTo(w * 0.48, -jawH * 1.24, w * 0.94, 0);
  // Lower lip
  ctx.quadraticCurveTo(w * 0.5, jawH * 1.24, 0, jawH * 1.12);
  ctx.quadraticCurveTo(-w * 0.5, jawH * 1.24, -w * 0.94, 0);
  ctx.closePath();
  ctx.stroke();

  // Glossy lip highlight
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(0, jawH * 0.65, w * 0.32, 0.25, Math.PI - 0.25);
  ctx.stroke();
}

/**
 * Crisp cartoon open or gripping hand with player-colored wristband & outline.
 */
function drawCartoonHand(
  ctx: CanvasRenderingContext2D,
  r: number,
  accent: string,
  halo: string,
  variant: 'open' | 'grip' | 'coins',
  side: PlayerSide
): void {
  const mirror = side === 'right' ? -1 : 1;

  // Player-color back glow
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(0, 0, r * 1.18, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.scale(mirror, 1);

  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  if (variant === 'grip') {
    // Closed gripping fist / grasping hand
    ctx.fillStyle = '#FDE68A';
    ctx.strokeStyle = accent;
    ctx.lineWidth = 4;

    // Palm / fist body
    ctx.beginPath();
    ctx.roundRect(-r * 0.54, -r * 0.38, r * 1.08, r * 0.92, r * 0.32);
    ctx.fill();
    ctx.stroke();

    // Curled fingers across front
    ctx.strokeStyle = '#B45309';
    ctx.lineWidth = 2.5;
    for (let i = -1; i <= 1; i++) {
      ctx.beginPath();
      ctx.roundRect(i * r * 0.28 - r * 0.13, -r * 0.34, r * 0.26, r * 0.42, r * 0.12);
      ctx.fillStyle = '#FEF3C7';
      ctx.fill();
      ctx.stroke();
    }

    // Thumb clamping across
    ctx.beginPath();
    ctx.roundRect(-r * 0.58, -r * 0.05, r * 0.56, r * 0.28, r * 0.14);
    ctx.fillStyle = '#FDE68A';
    ctx.fill();
    ctx.stroke();
  } else {
    // Clear open 5-finger palm hand
    ctx.fillStyle = '#FEF3C7';
    ctx.strokeStyle = accent;
    ctx.lineWidth = 4;

    // 4 upper fingers
    const fingerSpecs = [
      { x: -r * 0.42, top: -r * 0.72, w: r * 0.2, h: r * 0.58, rot: -0.14 },
      { x: -r * 0.14, top: -r * 0.95, w: r * 0.21, h: r * 0.72, rot: -0.04 },
      { x: r * 0.14, top: -r * 0.9, w: r * 0.21, h: r * 0.68, rot: 0.06 },
      { x: r * 0.4, top: -r * 0.68, w: r * 0.19, h: r * 0.54, rot: 0.16 },
    ];

    for (const fg of fingerSpecs) {
      ctx.save();
      ctx.translate(fg.x, -r * 0.12);
      ctx.rotate(fg.rot);
      ctx.beginPath();
      ctx.roundRect(-fg.w / 2, fg.top + r * 0.12, fg.w, fg.h, fg.w * 0.5);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Thumb sticking out to side
    ctx.save();
    ctx.translate(-r * 0.48, r * 0.14);
    ctx.rotate(-0.68);
    ctx.beginPath();
    ctx.roundRect(-r * 0.11, -r * 0.46, r * 0.22, r * 0.52, r * 0.11);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // Central palm body
    ctx.beginPath();
    ctx.roundRect(-r * 0.48, -r * 0.25, r * 0.96, r * 0.82, r * 0.32);
    ctx.fill();
    ctx.stroke();

    // Wristband in player color
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.roundRect(-r * 0.36, r * 0.45, r * 0.72, r * 0.24, 6);
    ctx.fill();

    if (variant === 'coins') {
      // Gold coin emblem on palm
      ctx.fillStyle = '#FACC15';
      ctx.strokeStyle = '#B45309';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, r * 0.14, r * 0.24, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  ctx.restore();
}

/**
 * Spinning hand cursor for Dreidel game.
 */
function drawSpinHand(
  ctx: CanvasRenderingContext2D,
  r: number,
  accent: string,
  halo: string,
  nowMs: number,
  side: PlayerSide
): void {
  drawCartoonHand(ctx, r * 0.92, accent, halo, 'open', side);

  const spin = nowMs * 0.008;
  ctx.strokeStyle = accent;
  ctx.lineWidth = 3.5;
  ctx.lineCap = 'round';
  for (let i = 0; i < 2; i++) {
    const startA = spin + i * Math.PI;
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.24, startA, startA + 1.55);
    ctx.stroke();

    const tipX = Math.cos(startA + 1.55) * r * 1.24;
    const tipY = Math.sin(startA + 1.55) * r * 1.24;
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(tipX, tipY, 4, 0, Math.PI * 2);
    ctx.fill();
  }
}

/**
 * Powdered-sugar throwing hand for Sugar War.
 */
function drawSugarHand(
  ctx: CanvasRenderingContext2D,
  r: number,
  accent: string,
  halo: string,
  nowMs: number,
  side: PlayerSide
): void {
  drawCartoonHand(ctx, r * 0.92, accent, halo, 'open', side);

  // Sparkling sugar crystals orbiting palm
  ctx.fillStyle = '#FFFFFF';
  for (let i = 0; i < 4; i++) {
    const a = nowMs * 0.004 + (i * Math.PI) / 2;
    const sx = Math.cos(a) * r * 0.95;
    const sy = Math.sin(a) * r * 0.95;
    ctx.beginPath();
    ctx.arc(sx, sy, 4, 0, Math.PI * 2);
    ctx.fill();
  }
}

/**
 * Pointing index finger with glowing fingertip spark for Simon Says.
 */
function drawPointingHand(
  ctx: CanvasRenderingContext2D,
  r: number,
  accent: string,
  halo: string,
  nowMs: number,
  side: PlayerSide
): void {
  const mirror = side === 'right' ? -1 : 1;

  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(0, 0, r * 1.15, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.scale(mirror, 1);
  ctx.fillStyle = '#FEF3C7';
  ctx.strokeStyle = accent;
  ctx.lineWidth = 4;
  ctx.lineJoin = 'round';

  // Extended pointing index finger centered near (0, -r*0.25)
  ctx.beginPath();
  ctx.roundRect(-r * 0.14, -r * 1.02, r * 0.28, r * 0.85, r * 0.14);
  ctx.fill();
  ctx.stroke();

  // Folded fist palm
  ctx.beginPath();
  ctx.roundRect(-r * 0.36, -r * 0.24, r * 0.78, r * 0.74, r * 0.28);
  ctx.fill();
  ctx.stroke();

  // Player-color wrist cuff
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.roundRect(-r * 0.3, r * 0.42, r * 0.64, r * 0.2, 5);
  ctx.fill();
  ctx.restore();

  // Glowing magic touch spark at index fingertip
  const pulse = 1 + Math.sin(nowMs * 0.015) * 0.22;
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.arc(0, -r * 1.0, 6 * pulse, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(0, -r * 1.0, 10 * pulse, 0, Math.PI * 2);
  ctx.stroke();
}

/**
 * Clear semi-transparent magnifying glass for Hanukkah Hunt so underlying items stay readable!
 */
function drawMagnifyingGlass(
  ctx: CanvasRenderingContext2D,
  r: number,
  accent: string,
  halo: string,
  side: PlayerSide
): void {
  const dir = side === 'left' ? 1 : -1;
  const lensR = r * 0.92;

  // Handle extending down-outward
  ctx.save();
  ctx.strokeStyle = '#78350F';
  ctx.lineWidth = Math.max(8, r * 0.34);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(dir * lensR * 0.66, lensR * 0.66);
  ctx.lineTo(dir * lensR * 1.45, lensR * 1.45);
  ctx.stroke();

  ctx.strokeStyle = accent;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(dir * lensR * 0.66, lensR * 0.66);
  ctx.lineTo(dir * lensR * 1.45, lensR * 1.45);
  ctx.stroke();

  // Semi-transparent glass fill so emoji/Hebrew label inside lens remains clear
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(0, 0, lensR, 0, Math.PI * 2);
  ctx.fill();

  // Lens shine arc
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(0, 0, lensR * 0.74, -Math.PI * 0.85, -Math.PI * 0.45);
  ctx.stroke();

  // Outer frame in player color
  ctx.strokeStyle = accent;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.arc(0, 0, lensR, 0, Math.PI * 2);
  ctx.stroke();

  ctx.restore();
}

function drawMiniShieldCursor(
  ctx: CanvasRenderingContext2D,
  r: number,
  accent: string,
  halo: string
): void {
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(0, 0, r * 1.1, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#1E3A8A';
  ctx.strokeStyle = accent;
  ctx.lineWidth = 4.5;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.85, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
}

function drawMiniSwordCursor(
  ctx: CanvasRenderingContext2D,
  r: number,
  accent: string,
  halo: string
): void {
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(0, 0, r * 1.05, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.rotate(0.45);
  ctx.fillStyle = '#E0F2FE';
  ctx.strokeStyle = accent;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(-5, 0);
  ctx.lineTo(-4, -r * 1.1);
  ctx.lineTo(0, -r * 1.3);
  ctx.lineTo(4, -r * 1.1);
  ctx.lineTo(5, 0);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#FACC15';
  ctx.fillRect(-14, -2, 28, 6);
  ctx.restore();
}
