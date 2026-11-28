import { soundEngine } from '../audio/soundEngine';
import { PlayerScores, PlayerSide } from '../types/game';
import { MotionDetector } from '../vision/motionDetector';

type ProjectileKind = 'grenade' | 'bomb';

interface ProjectileItem {
  id: number;
  ownerSide: PlayerSide;
  targetSide: PlayerSide;
  kind: ProjectileKind;
  damage: number;
  state: 'waiting' | 'flying';
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  startX: number;
  startY: number;
  targetX: number;
  targetY: number;
  progress: number; // 0..1 while flying
  flightSpeed: number;
  radius: number; // normalized to canvas width
  rotation: number;
  rotSpeed: number;
  bobPhase: number;
  spawnGrace: number; // seconds before newly spawned item can trigger
  mustExitHandFirst: boolean;
}

interface ExplosionParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  alpha: number;
  decay: number;
}

interface ShockwaveRing {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  color: string;
  alpha: number;
}

interface FloatingDamage {
  x: number;
  y: number;
  text: string;
  color: string;
  alpha: number;
  vy: number;
}

export class DuelGame {
  private items: ProjectileItem[] = [];
  private particles: ExplosionParticle[] = [];
  private rings: ShockwaveRing[] = [];
  private popups: FloatingDamage[] = [];

  private nextId = 1;
  private spawnCooldown: Record<PlayerSide, number> = { left: 0, right: 0 };
  private throwCooldown: Record<PlayerSide, number> = { left: 0, right: 0 };
  private shakeTimer: Record<PlayerSide, number> = { left: 0, right: 0 };
  private hitFlash: Record<PlayerSide, number> = { left: 0, right: 0 };
  private koTriggered = false;

  public reset(): void {
    this.items = [];
    this.particles = [];
    this.rings = [];
    this.popups = [];
    this.nextId = 1;
    this.spawnCooldown = { left: 0.1, right: 0.1 };
    this.throwCooldown = { left: 0, right: 0 };
    this.shakeTimer = { left: 0, right: 0 };
    this.hitFlash = { left: 0, right: 0 };
    this.koTriggered = false;

    // Seed 2 ready projectiles on each half immediately so players can throw right away
    this.spawnProjectile('left', null);
    this.spawnProjectile('left', null);
    this.spawnProjectile('right', null);
    this.spawnProjectile('right', null);
  }

  public isKnockout(): boolean {
    return this.koTriggered;
  }

  private spawnProjectile(side: PlayerSide, handPos: { normX: number; normY: number } | null): void {
    const isHeavyBomb = Math.random() < 0.25;
    const kind: ProjectileKind = isHeavyBomb ? 'bomb' : 'grenade';
    const damage = isHeavyBomb ? 6 : 4; // Paced damage (25 grenades or ~17 bombs for KO so HP doesn't run out too fast)
    const targetSide: PlayerSide = side === 'left' ? 'right' : 'left';

    let chosenX = side === 'left' ? 0.25 : 0.75;
    let chosenY = 0.5;

    for (let attempt = 0; attempt < 10; attempt++) {
      const candX = side === 'left' ? 0.11 + Math.random() * 0.30 : 0.59 + Math.random() * 0.30;
      const candY = 0.28 + Math.random() * 0.48;

      const farFromHand =
        !handPos || Math.hypot(candX - handPos.normX, candY - handPos.normY) >= 0.15;
      const farFromOthers = this.items
        .filter((it) => it.ownerSide === side && it.state === 'waiting')
        .every((it) => Math.hypot(candX - it.x, candY - it.y) >= 0.13);

      chosenX = candX;
      chosenY = candY;
      if (farFromHand && farFromOthers) {
        break;
      }
    }

    this.items.push({
      id: this.nextId++,
      ownerSide: side,
      targetSide,
      kind,
      damage,
      state: 'waiting',
      x: chosenX,
      y: chosenY,
      startX: chosenX,
      startY: chosenY,
      targetX: chosenX,
      targetY: chosenY,
      progress: 0,
      flightSpeed: isHeavyBomb ? 1.5 : 1.75,
      radius: isHeavyBomb ? 0.044 : 0.04,
      rotation: (Math.random() - 0.5) * 0.3,
      rotSpeed: (Math.random() - 0.5) * 1.5,
      bobPhase: Math.random() * Math.PI * 2,
      spawnGrace: 0.25,
      mustExitHandFirst:
        handPos !== null && Math.hypot(chosenX - handPos.normX, chosenY - handPos.normY) < 0.14,
    });
  }

  private launchProjectile(item: ProjectileItem): void {
    item.state = 'flying';
    item.progress = 0;
    item.startX = item.x;
    item.startY = item.y;
    item.targetX =
      item.targetSide === 'left'
        ? 0.12 + Math.random() * 0.28
        : 0.60 + Math.random() * 0.28;
    item.targetY = 0.28 + Math.random() * 0.46;
    item.rotSpeed = item.ownerSide === 'left' ? 8.5 : -8.5;

    soundEngine.playSugarThrow();
  }

  private spawnExplosion(xPx: number, yPx: number, damage: number, kind: ProjectileKind): void {
    const ringColor = kind === 'bomb' ? '#F97316' : '#FACC15';
    this.rings.push({
      x: xPx,
      y: yPx,
      radius: 14,
      maxRadius: kind === 'bomb' ? 115 : 88,
      color: ringColor,
      alpha: 0.95,
    });

    const count = kind === 'bomb' ? 28 : 20;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.28;
      const sp = 110 + Math.random() * (kind === 'bomb' ? 290 : 220);
      const color =
        i % 4 === 0
          ? '#FEF08A'
          : i % 4 === 1
          ? '#F97316'
          : i % 4 === 2
          ? '#EF4444'
          : '#475569';
      this.particles.push({
        x: xPx,
        y: yPx,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - 25,
        size: 4 + Math.random() * 7,
        color,
        alpha: 1,
        decay: 1.5 + Math.random() * 0.7,
      });
    }

    this.popups.push({
      x: xPx,
      y: yPx - 22,
      text: `-${damage}% 💥`,
      color: '#FB7185',
      alpha: 1,
      vy: -85,
    });
  }

  public update(
    dt: number,
    width: number,
    height: number,
    motion: MotionDetector,
    scores: PlayerScores
  ): boolean {
    let hpChanged = false;
    const aspect = width / Math.max(1, height);

    (['left', 'right'] as PlayerSide[]).forEach((side) => {
      this.shakeTimer[side] = Math.max(0, this.shakeTimer[side] - dt);
      this.hitFlash[side] = Math.max(0, this.hitFlash[side] - dt * 3.0);
      this.throwCooldown[side] = Math.max(0, this.throwCooldown[side] - dt);

      if (this.koTriggered) return;

      const waitingCount = this.items.filter(
        (it) => it.ownerSide === side && it.state === 'waiting'
      ).length;

      if (waitingCount < 3) {
        this.spawnCooldown[side] -= dt;
        if (this.spawnCooldown[side] <= 0) {
          this.spawnProjectile(side, motion.getPrimaryHandPos(side));
          this.spawnCooldown[side] = 0.8;
        }
      }
    });

    const activeItems: ProjectileItem[] = [];

    for (const item of this.items) {
      if (item.state === 'waiting') {
        item.bobPhase += dt * 3.4;
        item.spawnGrace = Math.max(0, item.spawnGrace - dt);
        const drawY = item.y + Math.sin(item.bobPhase) * 0.012;
        const rx = item.radius * 1.65;
        const ry = item.radius * aspect * 1.65;

        if (item.mustExitHandFirst) {
          const handPos = motion.getPrimaryHandPos(item.ownerSide);
          const stillInside =
            handPos !== null &&
            Math.abs(handPos.normX - item.x) < rx * 1.05 &&
            Math.abs(handPos.normY - drawY) < ry * 1.05;
          if (!stillInside) {
            item.mustExitHandFirst = false;
          }
        }

        if (!this.koTriggered && item.spawnGrace <= 0 && this.throwCooldown[item.ownerSide] <= 0) {
          const selectRes = motion.checkIntentionalSelect(item.ownerSide, item.x, drawY, rx, ry);
          const sweepHit = !item.mustExitHandFirst && motion.getRegionMotion(item.x, drawY, rx, ry) > 0.25;
          const allowedSelect = selectRes.hit && (!selectRes.viaHand || !item.mustExitHandFirst);

          if (allowedSelect || sweepHit) {
            item.y = drawY;
            this.throwCooldown[item.ownerSide] = 0.15;
            this.launchProjectile(item);
          }
        }

        activeItems.push(item);
      } else {
        item.progress += item.flightSpeed * dt;
        item.rotation += item.rotSpeed * dt;

        const arcLift = Math.sin(Math.min(1, item.progress) * Math.PI) * 0.16;
        item.x = item.startX + (item.targetX - item.startX) * item.progress;
        item.y = item.startY + (item.targetY - item.startY) * item.progress - arcLift;

        // Smoke & fuse spark trail while flying across divider
        if (this.particles.length < 140) {
          this.particles.push({
            x: item.x * width + (Math.random() - 0.5) * 8,
            y: item.y * height + (Math.random() - 0.5) * 8,
            vx: (Math.random() - 0.5) * 35,
            vy: -25 - Math.random() * 25,
            size: 3.5 + Math.random() * 4.5,
            color: Math.random() < 0.45 ? '#FACC15' : '#94A3B8',
            alpha: 0.85,
            decay: 2.6,
          });
        }

        if (item.progress >= 1.0) {
          if (!this.koTriggered) {
            scores[item.targetSide] = Math.max(0, scores[item.targetSide] - item.damage);
            hpChanged = true;
            this.shakeTimer[item.targetSide] = 0.3;
            this.hitFlash[item.targetSide] = 1.0;
            soundEngine.playBomb();
            this.spawnExplosion(item.targetX * width, item.targetY * height, item.damage, item.kind);

            if (scores[item.targetSide] <= 0) {
              this.koTriggered = true;
            }
          }
          continue;
        }

        activeItems.push(item);
      }
    }

    this.items = activeItems;

    // Update shockwave rings
    const activeRings: ShockwaveRing[] = [];
    for (const r of this.rings) {
      r.radius += (r.maxRadius - r.radius) * Math.min(1, dt * 11);
      r.alpha -= 2.4 * dt;
      if (r.alpha > 0.03) activeRings.push(r);
    }
    this.rings = activeRings;

    // Update explosion particles
    const activeParticles: ExplosionParticle[] = [];
    for (const p of this.particles) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 220 * dt;
      p.alpha -= p.decay * dt;
      if (p.alpha > 0.03) activeParticles.push(p);
    }
    this.particles = activeParticles;

    // Update floating -4% / -6% popups
    const activePopups: FloatingDamage[] = [];
    for (const pop of this.popups) {
      pop.y += pop.vy * dt;
      pop.alpha -= 1.4 * dt;
      if (pop.alpha > 0.03) activePopups.push(pop);
    }
    this.popups = activePopups;

    return hpChanged;
  }

  public draw(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    const now = performance.now();
    const halfW = width / 2;

    // 1. Per-side hit flash & crisp prompt bar
    (['left', 'right'] as PlayerSide[]).forEach((side) => {
      const isLeft = side === 'left';
      const xStart = isLeft ? 0 : halfW;
      const shakeAmt =
        this.shakeTimer[side] > 0 ? Math.sin(now * 0.09) * 6 * (this.shakeTimer[side] / 0.3) : 0;

      ctx.save();
      ctx.beginPath();
      ctx.rect(xStart, 0, halfW, height);
      ctx.clip();

      if (this.hitFlash[side] > 0.02) {
        ctx.strokeStyle = `rgba(244, 63, 94, ${this.hitFlash[side] * 0.85})`;
        ctx.lineWidth = 10;
        ctx.strokeRect(xStart + 5, 5, halfW - 10, height - 10);
      }

      const centerX = xStart + halfW / 2 + shakeAmt;
      const labelFontSize = Math.max(11, Math.min(14, Math.round(halfW * 0.065)));
      ctx.font = `700 ${labelFontSize}px Rubik, sans-serif`;
      ctx.textAlign = 'center';
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(9, 18, 44, 0.9)';
      const hint = 'הכו או לחצו על הרימון והפצצה כדי לזרוק ליריב! 💣';
      ctx.strokeText(hint, centerX, height - 22, halfW * 0.92);
      ctx.fillStyle = '#FEF08A';
      ctx.fillText(hint, centerX, height - 22, halfW * 0.92);

      ctx.restore();
    });

    // 2. Draw waiting & flying grenades/bombs
    for (const item of this.items) {
      const cx = item.x * width;
      const cy =
        (item.state === 'waiting' ? item.y + Math.sin(item.bobPhase) * 0.012 : item.y) * height;
      const scale =
        item.state === 'flying'
          ? 1 + Math.sin(Math.min(1, item.progress) * Math.PI) * 0.38
          : 1;
      const r = Math.max(19, item.radius * width) * scale;

      ctx.save();
      ctx.translate(cx, cy);

      // Clear glowing target ring when waiting on player's side
      if (item.state === 'waiting') {
        const pulse = 1 + Math.sin(now * 0.009 + item.id) * 0.08;
        const ringColor = item.ownerSide === 'left' ? '#38BDF8' : '#FACC15';
        ctx.strokeStyle = ringColor;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(0, 0, r * 1.28 * pulse, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle =
          item.ownerSide === 'left' ? 'rgba(56, 189, 248, 0.16)' : 'rgba(250, 204, 21, 0.16)';
        ctx.fill();
      }

      ctx.rotate(item.rotation);
      if (item.kind === 'grenade') {
        this.drawGrenade(ctx, r, now);
      } else {
        this.drawHeavyBomb(ctx, r, now);
      }
      ctx.restore();

      // Subtle damage pill badge under waiting projectile
      if (item.state === 'waiting') {
        ctx.save();
        ctx.font = '800 12px Fredoka, Rubik, sans-serif';
        ctx.textAlign = 'center';
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = 'rgba(9, 18, 44, 0.92)';
        const badge = `-${item.damage}%`;
        ctx.strokeText(badge, cx, cy + r * 1.35);
        ctx.fillStyle = item.kind === 'bomb' ? '#FB923C' : '#FEF08A';
        ctx.fillText(badge, cx, cy + r * 1.35);
        ctx.restore();
      }
    }

    // 3. Draw shockwave rings
    for (const ring of this.rings) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, ring.alpha);
      ctx.strokeStyle = ring.color;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(ring.x, ring.y, ring.radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 4. Draw explosion particles
    for (const p of this.particles) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, p.alpha);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 5. Draw floating damage popups
    for (const pop of this.popups) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, pop.alpha);
      ctx.font = '800 34px Fredoka, Rubik, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 5;
      ctx.strokeStyle = 'rgba(9, 18, 44, 0.92)';
      ctx.strokeText(pop.text, pop.x, pop.y);
      ctx.fillStyle = pop.color;
      ctx.fillText(pop.text, pop.x, pop.y);
      ctx.restore();
    }
  }

  private drawGrenade(ctx: CanvasRenderingContext2D, r: number, now: number): void {
    // Top cap & safety lever
    ctx.fillStyle = '#94A3B8';
    ctx.fillRect(-r * 0.22, -r * 1.04, r * 0.44, r * 0.28);
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = Math.max(2, r * 0.08);
    ctx.beginPath();
    ctx.arc(-r * 0.36, -r * 0.88, r * 0.2, 0, Math.PI * 2);
    ctx.stroke();

    // Olive-green pineapple grenade body
    const bodyGrad = ctx.createRadialGradient(-r * 0.25, -r * 0.2, r * 0.1, 0, r * 0.08, r);
    bodyGrad.addColorStop(0, '#84CC16');
    bodyGrad.addColorStop(0.55, '#4D7C0F');
    bodyGrad.addColorStop(1, '#1A2E05');
    ctx.fillStyle = bodyGrad;
    ctx.strokeStyle = '#BEF264';
    ctx.lineWidth = Math.max(2, r * 0.07);
    ctx.beginPath();
    ctx.ellipse(0, r * 0.1, r * 0.74, r * 0.88, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Segmented waffle grid lines
    ctx.strokeStyle = 'rgba(26, 46, 5, 0.65)';
    ctx.lineWidth = Math.max(1.5, r * 0.06);
    ctx.beginPath();
    ctx.moveTo(-r * 0.66, -r * 0.15);
    ctx.lineTo(r * 0.66, -r * 0.15);
    ctx.moveTo(-r * 0.72, r * 0.2);
    ctx.lineTo(r * 0.72, r * 0.2);
    ctx.moveTo(-r * 0.54, r * 0.54);
    ctx.lineTo(r * 0.54, r * 0.54);
    ctx.moveTo(0, -r * 0.72);
    ctx.lineTo(0, r * 0.92);
    ctx.stroke();

    // Glowing spark on top
    const pulse = 0.85 + Math.sin(now * 0.025) * 0.25;
    ctx.fillStyle = '#FACC15';
    ctx.beginPath();
    ctx.arc(r * 0.3, -r * 1.02, r * 0.2 * pulse, 0, Math.PI * 2);
    ctx.fill();
  }

  private drawHeavyBomb(ctx: CanvasRenderingContext2D, r: number, now: number): void {
    // Curved fuse
    ctx.strokeStyle = '#F59E0B';
    ctx.lineWidth = Math.max(3, r * 0.12);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, -r * 0.75);
    ctx.quadraticCurveTo(r * 0.35, -r * 1.18, r * 0.58, -r * 0.96);
    ctx.stroke();

    // Sparkling fuse tip
    const pulse = 0.85 + Math.sin(now * 0.03) * 0.25;
    ctx.fillStyle = '#FACC15';
    ctx.beginPath();
    ctx.arc(r * 0.6, -r * 0.96, r * 0.24 * pulse, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#EF4444';
    ctx.beginPath();
    ctx.arc(r * 0.6, -r * 0.96, r * 0.12 * pulse, 0, Math.PI * 2);
    ctx.fill();

    // Heavy iron sphere
    const bombGrad = ctx.createRadialGradient(-r * 0.28, -r * 0.28, r * 0.1, 0, 0, r);
    bombGrad.addColorStop(0, '#64748B');
    bombGrad.addColorStop(0.5, '#1E293B');
    bombGrad.addColorStop(1, '#020617');
    ctx.fillStyle = bombGrad;
    ctx.strokeStyle = '#FB923C';
    ctx.lineWidth = Math.max(2.5, r * 0.08);
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.88, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Fiery flame emblem in center
    ctx.fillStyle = '#F97316';
    ctx.beginPath();
    ctx.arc(0, r * 0.06, r * 0.28, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#FEF08A';
    ctx.beginPath();
    ctx.arc(0, r * 0.1, r * 0.14, 0, Math.PI * 2);
    ctx.fill();
  }
}
