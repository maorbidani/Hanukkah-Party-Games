import { soundEngine } from '../audio/soundEngine';
import { PlayerScores, PlayerSide } from '../types/game';
import { MotionDetector } from '../vision/motionDetector';

type PowerUpKind = 'medkit' | 'rapid' | 'shield';

interface PlayerRifle {
  side: PlayerSide;
  state: 'pickup' | 'equipped';
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  pickupX: number;
  pickupY: number;
  bobPhase: number;
  ammo: number;
  maxAmmo: number;
  reloadingTimer: number;
  fireTimer: number;
  muzzleFlash: number; // 0..1
  recoil: number; // 0..1
  lockedOn: boolean;
  lostHandTimer: number;
  rapidTimer: number;
  shieldTimer: number;
}

interface PowerUpItem {
  id: number;
  side: PlayerSide;
  kind: PowerUpKind;
  x: number;
  y: number;
  ttl: number;
  bobPhase: number;
}

interface OpponentTarget {
  x: number;
  y: number;
  hasLiveHand: boolean;
  absentTimer: number;
  patrolPhase: number;
}

interface BulletTracer {
  ownerSide: PlayerSide;
  targetSide: PlayerSide;
  x: number;
  y: number;
  prevX: number;
  vx: number;
  damage: number;
  isRapid: boolean;
}

interface ImpactParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  alpha: number;
  decay: number;
}

interface FloatingText {
  x: number;
  y: number;
  text: string;
  color: string;
  alpha: number;
  vy: number;
}

const MAX_AMMO = 8;
const RELOAD_ZONE_Y = 0.75; // dip hand below 75% screen height to reload magazine
const RELOAD_DURATION = 0.28; // quick 0.28s reload
const AIM_Y_TOLERANCE = 0.115; // lined up opposite opponent (~11.5% vertical band)
const FIRE_INTERVAL = 0.26;
const RAPID_FIRE_INTERVAL = 0.14;
const BULLET_DAMAGE = 5;
const BULLET_SPEED = 3.9;
const MEDKIT_HEAL = 15;
const RAPID_DURATION = 4.5;
const SHIELD_DURATION = 2.6;

export class DuelGame {
  private rifles!: Record<PlayerSide, PlayerRifle>;
  private targets!: Record<PlayerSide, OpponentTarget>;
  private powerUps: PowerUpItem[] = [];
  private bullets: BulletTracer[] = [];
  private particles: ImpactParticle[] = [];
  private popups: FloatingText[] = [];

  private nextPowerUpId = 1;
  private powerUpTimers: Record<PlayerSide, number> = { left: 3.5, right: 4.5 };
  private shakeTimer: Record<PlayerSide, number> = { left: 0, right: 0 };
  private hitFlash: Record<PlayerSide, number> = { left: 0, right: 0 };
  private shieldFlash: Record<PlayerSide, number> = { left: 0, right: 0 };
  private koTriggered = false;

  constructor() {
    this.reset();
  }

  public reset(): void {
    this.rifles = {
      left: {
        side: 'left',
        state: 'pickup',
        x: 0.22,
        y: 0.54,
        pickupX: 0.22,
        pickupY: 0.54,
        bobPhase: 0,
        ammo: MAX_AMMO,
        maxAmmo: MAX_AMMO,
        reloadingTimer: 0,
        fireTimer: 0,
        muzzleFlash: 0,
        recoil: 0,
        lockedOn: false,
        lostHandTimer: 0,
        rapidTimer: 0,
        shieldTimer: 0,
      },
      right: {
        side: 'right',
        state: 'pickup',
        x: 0.78,
        y: 0.54,
        pickupX: 0.78,
        pickupY: 0.54,
        bobPhase: Math.PI,
        ammo: MAX_AMMO,
        maxAmmo: MAX_AMMO,
        reloadingTimer: 0,
        fireTimer: 0,
        muzzleFlash: 0,
        recoil: 0,
        lockedOn: false,
        lostHandTimer: 0,
        rapidTimer: 0,
        shieldTimer: 0,
      },
    };

    this.targets = {
      left: { x: 0.24, y: 0.54, hasLiveHand: false, absentTimer: 0, patrolPhase: 0.4 },
      right: { x: 0.76, y: 0.54, hasLiveHand: false, absentTimer: 0, patrolPhase: 2.2 },
    };

    this.powerUps = [];
    this.bullets = [];
    this.particles = [];
    this.popups = [];
    this.nextPowerUpId = 1;
    this.powerUpTimers = { left: 3.4, right: 4.2 };
    this.shakeTimer = { left: 0, right: 0 };
    this.hitFlash = { left: 0, right: 0 };
    this.shieldFlash = { left: 0, right: 0 };
    this.koTriggered = false;
  }

  public isKnockout(): boolean {
    return this.koTriggered;
  }

  public getEquippedState(): Partial<Record<PlayerSide, { lockedOn: boolean }>> {
    const res: Partial<Record<PlayerSide, { lockedOn: boolean }>> = {};
    (['left', 'right'] as PlayerSide[]).forEach((side) => {
      if (this.rifles[side].state === 'equipped') {
        res[side] = { lockedOn: this.rifles[side].lockedOn };
      }
    });
    return res;
  }

  public getPowerUps(): ReadonlyArray<{ id: number; side: PlayerSide; kind: PowerUpKind; x: number; y: number }> {
    return this.powerUps;
  }

  public getPlayerStatus(side: PlayerSide): {
    equipped: boolean;
    ammo: number;
    maxAmmo: number;
    reloading: boolean;
    rapidActive: boolean;
    shieldActive: boolean;
    lockedOn: boolean;
  } {
    const r = this.rifles[side];
    return {
      equipped: r.state === 'equipped',
      ammo: r.ammo,
      maxAmmo: r.maxAmmo,
      reloading: r.reloadingTimer > 0,
      rapidActive: r.rapidTimer > 0,
      shieldActive: r.shieldTimer > 0,
      lockedOn: r.lockedOn,
    };
  }

  private spawnPowerUp(side: PlayerSide, handPos: { normX: number; normY: number } | null): void {
    const kinds: PowerUpKind[] = ['medkit', 'rapid', 'shield'];
    const kind = kinds[Math.floor(Math.random() * kinds.length)];

    let x = side === 'left' ? 0.24 : 0.76;
    let y = 0.42;
    for (let attempt = 0; attempt < 8; attempt++) {
      const candX = side === 'left' ? 0.13 + Math.random() * 0.24 : 0.63 + Math.random() * 0.24;
      const candY = 0.24 + Math.random() * 0.42;
      if (!handPos || Math.hypot(candX - handPos.normX, candY - handPos.normY) >= 0.14) {
        x = candX;
        y = candY;
        break;
      }
    }

    this.powerUps.push({
      id: this.nextPowerUpId++,
      side,
      kind,
      x,
      y,
      ttl: 7.5,
      bobPhase: Math.random() * Math.PI * 2,
    });
  }

  private spawnShotEffects(
    barrelX: number,
    barrelY: number,
    dir: number,
    isRapid: boolean,
    width: number,
    height: number
  ): void {
    const bx = barrelX * width;
    const by = barrelY * height;

    for (let i = 0; i < 6; i++) {
      if (this.particles.length >= 160) break;
      const isShell = i === 0;
      this.particles.push({
        x: bx - dir * (isShell ? 24 : 0),
        y: by,
        vx: isShell ? -dir * (45 + Math.random() * 55) : dir * (160 + Math.random() * 190),
        vy: isShell ? -95 - Math.random() * 50 : (Math.random() - 0.5) * 90,
        size: isShell ? 4.5 : 3 + Math.random() * 3.5,
        color: isShell ? '#F59E0B' : isRapid ? '#38BDF8' : i % 2 === 0 ? '#FEF08A' : '#FB923C',
        alpha: 1,
        decay: isShell ? 1.8 : 4.2,
      });
    }
  }

  private spawnBurst(xPx: number, yPx: number, text: string, color: string, particleColor: string): void {
    for (let i = 0; i < 16; i++) {
      if (this.particles.length >= 160) break;
      const a = (i / 16) * Math.PI * 2 + (Math.random() - 0.5) * 0.25;
      const sp = 90 + Math.random() * 200;
      this.particles.push({
        x: xPx,
        y: yPx,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        size: 3.5 + Math.random() * 4.5,
        color: i % 3 === 0 ? '#FFFFFF' : particleColor,
        alpha: 1,
        decay: 2.2 + Math.random() * 0.6,
      });
    }

    this.popups.push({
      x: xPx,
      y: yPx - 20,
      text,
      color,
      alpha: 1,
      vy: -76,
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

    const liveHands: Record<PlayerSide, { normX: number; normY: number } | null> = {
      left: motion.getPrimaryHandPos('left'),
      right: motion.getPrimaryHandPos('right'),
    };

    // 1. Update target positions & spawn tactical power-ups per side
    (['left', 'right'] as PlayerSide[]).forEach((side) => {
      this.shakeTimer[side] = Math.max(0, this.shakeTimer[side] - dt);
      this.hitFlash[side] = Math.max(0, this.hitFlash[side] - dt * 3.2);
      this.shieldFlash[side] = Math.max(0, this.shieldFlash[side] - dt * 3.5);

      const pos = liveHands[side];
      const tgt = this.targets[side];
      if (pos) {
        tgt.hasLiveHand = true;
        tgt.absentTimer = 0;
        tgt.x =
          side === 'left'
            ? Math.max(0.08, Math.min(0.43, pos.normX))
            : Math.max(0.57, Math.min(0.92, pos.normX));
        tgt.y = Math.max(0.18, Math.min(0.86, pos.normY));
      } else {
        tgt.hasLiveHand = false;
        tgt.absentTimer += dt;
        if (tgt.absentTimer > 0.7) {
          tgt.patrolPhase += dt * 1.45;
          tgt.x = side === 'left' ? 0.24 : 0.76;
          tgt.y = 0.52 + Math.sin(tgt.patrolPhase) * 0.22;
        }
      }

      if (!this.koTriggered) {
        const hasPowerUpOnSide = this.powerUps.some((p) => p.side === side);
        if (!hasPowerUpOnSide) {
          this.powerUpTimers[side] -= dt;
          if (this.powerUpTimers[side] <= 0) {
            this.spawnPowerUp(side, pos);
            this.powerUpTimers[side] = 5.5 + Math.random() * 2.2;
          }
        }
      }
    });

    // 2. Power-up pickup checks
    const remainingPowerUps: PowerUpItem[] = [];
    for (const pu of this.powerUps) {
      pu.ttl -= dt;
      pu.bobPhase += dt * 4.2;
      if (pu.ttl <= 0) continue;

      const drawY = pu.y + Math.sin(pu.bobPhase) * 0.012;
      const rx = 0.068;
      const ry = 0.068 * aspect;
      const handPos = liveHands[pu.side];

      const selectRes = motion.checkIntentionalSelect(pu.side, pu.x, drawY, rx, ry);
      const handInside =
        handPos !== null &&
        Math.hypot((handPos.normX - pu.x) / rx, (handPos.normY - drawY) / ry) <= 1.05;
      const regionHit = motion.getRegionMotion(pu.x, drawY, rx, ry) > 0.25;

      if (!this.koTriggered && (selectRes.hit || handInside || regionHit)) {
        const rifle = this.rifles[pu.side];
        const px = pu.x * width;
        const py = drawY * height;

        if (pu.kind === 'medkit') {
          const prevHp = scores[pu.side];
          scores[pu.side] = Math.min(100, scores[pu.side] + MEDKIT_HEAL);
          if (scores[pu.side] !== prevHp) hpChanged = true;
          this.spawnBurst(px, py, `+${MEDKIT_HEAL}% ❤️`, '#4ADE80', '#4ADE80');
        } else if (pu.kind === 'rapid') {
          rifle.rapidTimer = RAPID_DURATION;
          rifle.ammo = rifle.maxAmmo;
          rifle.reloadingTimer = 0;
          this.spawnBurst(px, py, 'אש כפולה! ⚡', '#38BDF8', '#38BDF8');
        } else {
          rifle.shieldTimer = SHIELD_DURATION;
          this.spawnBurst(px, py, 'מגן פעיל! 🛡️', '#FACC15', '#60A5FA');
        }

        soundEngine.playPowerup();
        continue;
      }

      remainingPowerUps.push(pu);
    }
    this.powerUps = remainingPowerUps;

    // 3. Update each player's rifle pickup, ammo/reload, aiming lock-on, and firing
    (['left', 'right'] as PlayerSide[]).forEach((side) => {
      const rifle = this.rifles[side];
      const handPos = liveHands[side];
      const oppSide: PlayerSide = side === 'left' ? 'right' : 'left';
      const oppTarget = this.targets[oppSide];

      rifle.bobPhase += dt * 3.4;
      rifle.muzzleFlash = Math.max(0, rifle.muzzleFlash - dt * 9.5);
      rifle.recoil = Math.max(0, rifle.recoil - dt * 8.0);
      rifle.fireTimer = Math.max(0, rifle.fireTimer - dt);
      rifle.rapidTimer = Math.max(0, rifle.rapidTimer - dt);
      rifle.shieldTimer = Math.max(0, rifle.shieldTimer - dt);

      if (rifle.state === 'pickup') {
        rifle.lockedOn = false;
        const drawY = rifle.pickupY + Math.sin(rifle.bobPhase) * 0.012;
        const rx = 0.085;
        const ry = 0.085 * aspect;

        const selectRes = motion.checkIntentionalSelect(side, rifle.pickupX, drawY, rx, ry);
        const handInside =
          handPos !== null &&
          Math.hypot((handPos.normX - rifle.pickupX) / rx, (handPos.normY - drawY) / ry) <= 1.05;
        const regionHit = motion.getRegionMotion(rifle.pickupX, drawY, rx, ry) > 0.25;

        if (!this.koTriggered && (selectRes.hit || handInside || regionHit)) {
          rifle.state = 'equipped';
          rifle.x = handPos ? handPos.normX : rifle.pickupX;
          rifle.y = handPos ? handPos.normY : drawY;
          rifle.ammo = rifle.maxAmmo;
          rifle.reloadingTimer = 0;
          rifle.lostHandTimer = 0;
          rifle.fireTimer = 0.05;
          soundEngine.playGunPickup();
        }
        return;
      }

      // Equipped state
      if (handPos) {
        rifle.lostHandTimer = 0;
        rifle.x =
          side === 'left'
            ? Math.max(0.08, Math.min(0.42, handPos.normX))
            : Math.max(0.58, Math.min(0.92, handPos.normX));
        rifle.y = Math.max(0.18, Math.min(0.88, handPos.normY));
      } else {
        rifle.lostHandTimer += dt;
        if (rifle.lostHandTimer > 2.8) {
          rifle.state = 'pickup';
          rifle.x = rifle.pickupX;
          rifle.y = rifle.pickupY;
          rifle.lockedOn = false;
          rifle.reloadingTimer = 0;
          return;
        }
      }

      // Magazine reload when player dips hand into bottom reload strip
      if (rifle.reloadingTimer > 0) {
        rifle.reloadingTimer = Math.max(0, rifle.reloadingTimer - dt);
        rifle.lockedOn = false;
        if (rifle.reloadingTimer === 0) {
          rifle.ammo = rifle.maxAmmo;
          this.popups.push({
            x: rifle.x * width,
            y: rifle.y * height - 28,
            text: `+${rifle.maxAmmo} 🔄`,
            color: '#4ADE80',
            alpha: 1,
            vy: -65,
          });
        }
        return;
      }

      const needsReload = rifle.ammo === 0 || (rifle.ammo <= 3 && rifle.y >= 0.79);
      if (needsReload && rifle.y >= RELOAD_ZONE_Y) {
        rifle.reloadingTimer = RELOAD_DURATION;
        rifle.lockedOn = false;
        soundEngine.playGunPickup();
        return;
      }

      const alignedY = Math.abs(rifle.y - oppTarget.y) <= AIM_Y_TOLERANCE;
      rifle.lockedOn = alignedY && rifle.ammo > 0 && !this.koTriggered;

      if (rifle.lockedOn && rifle.fireTimer <= 0) {
        const isRapid = rifle.rapidTimer > 0;
        rifle.fireTimer = isRapid ? RAPID_FIRE_INTERVAL : FIRE_INTERVAL;
        rifle.ammo = Math.max(0, rifle.ammo - 1);
        rifle.muzzleFlash = 1.0;
        rifle.recoil = 1.0;

        const dir = side === 'left' ? 1 : -1;
        const barrelX = rifle.x + dir * 0.055;
        const barrelY = rifle.y - 0.008;

        if (isRapid) {
          // Twin parallel high-speed rounds
          this.bullets.push(
            {
              ownerSide: side,
              targetSide: oppSide,
              x: barrelX,
              y: barrelY - 0.015,
              prevX: barrelX,
              vx: dir * BULLET_SPEED * 1.15,
              damage: BULLET_DAMAGE,
              isRapid: true,
            },
            {
              ownerSide: side,
              targetSide: oppSide,
              x: barrelX,
              y: barrelY + 0.015,
              prevX: barrelX,
              vx: dir * BULLET_SPEED * 1.15,
              damage: BULLET_DAMAGE,
              isRapid: true,
            }
          );
        } else {
          this.bullets.push({
            ownerSide: side,
            targetSide: oppSide,
            x: barrelX,
            y: barrelY,
            prevX: barrelX,
            vx: dir * BULLET_SPEED,
            damage: BULLET_DAMAGE,
            isRapid: false,
          });
        }

        this.spawnShotEffects(barrelX, barrelY, dir, isRapid, width, height);
        soundEngine.playGunshot();

        if (rifle.ammo === 0) {
          soundEngine.playEmptyClick();
        }
      }
    });

    // 4. Advance bullets, check temporary shield blocks, and apply opponent hits
    const activeBullets: BulletTracer[] = [];
    for (const b of this.bullets) {
      b.prevX = b.x;
      b.x += b.vx * dt;

      const targetSide = b.targetSide;
      const targetRifle = this.rifles[targetSide];
      const shieldLineX = targetSide === 'left' ? 0.44 : 0.56;

      // Shield interception near center line on defender's half
      if (targetRifle.shieldTimer > 0) {
        const hitShield =
          b.vx > 0
            ? b.prevX <= shieldLineX && b.x >= shieldLineX
            : b.prevX >= shieldLineX && b.x <= shieldLineX;
        if (hitShield) {
          this.shieldFlash[targetSide] = 1.0;
          this.spawnBurst(shieldLineX * width, b.y * height, 'נחסם! 🛡️', '#60A5FA', '#93C5FD');
          soundEngine.playShieldBlock();
          continue;
        }
      }

      const target = this.targets[targetSide];
      const crossedTarget =
        b.vx > 0
          ? b.prevX <= target.x && b.x >= target.x
          : b.prevX >= target.x && b.x <= target.x;

      if (crossedTarget) {
        if (Math.abs(b.y - target.y) <= 0.16 && !this.koTriggered) {
          scores[targetSide] = Math.max(0, scores[targetSide] - b.damage);
          hpChanged = true;
          this.shakeTimer[targetSide] = 0.2;
          this.hitFlash[targetSide] = 1.0;
          this.spawnBurst(
            target.x * width,
            b.y * height,
            `-${b.damage}% 💥`,
            '#FB7185',
            b.isRapid ? '#38BDF8' : '#FB7185'
          );

          if (scores[targetSide] <= 0) {
            this.koTriggered = true;
          }
          continue;
        }
      }

      if (b.x > -0.05 && b.x < 1.05) {
        activeBullets.push(b);
      }
    }
    this.bullets = activeBullets;

    // 5. Particles & popups
    const activeParticles: ImpactParticle[] = [];
    for (const p of this.particles) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 260 * dt;
      p.alpha -= p.decay * dt;
      if (p.alpha > 0.03) activeParticles.push(p);
    }
    this.particles = activeParticles;

    const activePopups: FloatingText[] = [];
    for (const pop of this.popups) {
      pop.y += pop.vy * dt;
      pop.alpha -= 1.45 * dt;
      if (pop.alpha > 0.03) activePopups.push(pop);
    }
    this.popups = activePopups;

    return hpChanged;
  }

  public draw(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    const now = performance.now();
    const halfW = width / 2;

    // 1. Per-side hit flash, reload zone banner when empty, active buffs, & bottom prompt
    (['left', 'right'] as PlayerSide[]).forEach((side) => {
      const isLeft = side === 'left';
      const xStart = isLeft ? 0 : halfW;
      const rifle = this.rifles[side];
      const shakeAmt =
        this.shakeTimer[side] > 0 ? Math.sin(now * 0.1) * 7 * (this.shakeTimer[side] / 0.2) : 0;

      ctx.save();
      ctx.beginPath();
      ctx.rect(xStart, 0, halfW, height);
      ctx.clip();

      if (this.hitFlash[side] > 0.02) {
        ctx.strokeStyle = `rgba(244, 63, 94, ${this.hitFlash[side] * 0.9})`;
        ctx.lineWidth = 10;
        ctx.strokeRect(xStart + 5, 5, halfW - 10, height - 10);
      }

      // Glowing Energy Shield Barrier protecting player's half
      if (rifle.shieldTimer > 0) {
        const sx = (isLeft ? 0.44 : 0.56) * width;
        const flashBoost = this.shieldFlash[side] * 0.35;
        ctx.strokeStyle = `rgba(96, 165, 250, ${0.72 + flashBoost})`;
        ctx.lineWidth = 8 + this.shieldFlash[side] * 5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(sx, height * 0.15);
        ctx.lineTo(sx, height * 0.86);
        ctx.stroke();

        ctx.strokeStyle = '#E0F2FE';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(sx, height * 0.15);
        ctx.lineTo(sx, height * 0.86);
        ctx.stroke();
      }

      // Highlighted bottom reload zone when magazine hits 0
      if (rifle.state === 'equipped' && rifle.ammo === 0 && rifle.reloadingTimer === 0) {
        const pulseAlpha = 0.22 + Math.sin(now * 0.015) * 0.1;
        ctx.fillStyle = `rgba(251, 146, 60, ${pulseAlpha})`;
        ctx.fillRect(xStart + 10, height * RELOAD_ZONE_Y, halfW - 20, height * (1 - RELOAD_ZONE_Y) - 42);
        ctx.strokeStyle = '#FB923C';
        ctx.setLineDash([8, 6]);
        ctx.lineWidth = 3;
        ctx.strokeRect(xStart + 10, height * RELOAD_ZONE_Y, halfW - 20, height * (1 - RELOAD_ZONE_Y) - 42);
        ctx.setLineDash([]);
      }

      const hint =
        rifle.state === 'pickup'
          ? 'תפסו את הרובה כדי להתחיל! 🔫'
          : rifle.reloadingTimer > 0
          ? 'טוען מחסנית... 🔄'
          : rifle.ammo === 0
          ? 'נגמרו הכדורים! הורידו יד למטה לטעינה 🔄'
          : rifle.lockedOn
          ? rifle.rapidTimer > 0
            ? 'אש כפולה אוטומטית על היריב! ⚡🔥'
            : 'נעול על היריב — אש אוטומטית! 🔥'
          : 'כוונו מול היריב כדי לירות | אספו בונוסים! 🎯';

      const centerX = xStart + halfW / 2 + shakeAmt;
      const labelFontSize = Math.max(11, Math.min(14, Math.round(halfW * 0.065)));
      ctx.font = `700 ${labelFontSize}px Rubik, sans-serif`;
      ctx.textAlign = 'center';
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(9, 18, 44, 0.9)';
      ctx.strokeText(hint, centerX, height - 22, halfW * 0.92);
      ctx.fillStyle =
        rifle.ammo === 0
          ? '#FB923C'
          : rifle.lockedOn
          ? '#4ADE80'
          : '#FEF08A';
      ctx.fillText(hint, centerX, height - 22, halfW * 0.92);

      // Compact Ammo + Active Buff indicator row beneath top HUD
      if (rifle.state === 'equipped') {
        const pipStartX = isLeft ? xStart + 18 : xStart + halfW - 18 - rifle.maxAmmo * 12;
        const pipY = height * 0.14;
        for (let i = 0; i < rifle.maxAmmo; i++) {
          ctx.fillStyle =
            i < rifle.ammo
              ? rifle.rapidTimer > 0
                ? '#38BDF8'
                : '#FACC15'
              : 'rgba(15, 23, 42, 0.65)';
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.roundRect(pipStartX + i * 12, pipY, 8, 16, 2);
          ctx.fill();
          ctx.stroke();
        }
      }

      ctx.restore();
    });

    // 2. Draw floating Power-Ups (Medkit ❤️, Rapid-Fire ⚡, Shield 🛡️)
    for (const pu of this.powerUps) {
      const cx = pu.x * width;
      const cy = (pu.y + Math.sin(pu.bobPhase) * 0.012) * height;
      const r = Math.max(20, Math.min(28, width * 0.025));
      const pulse = 1 + Math.sin(now * 0.012 + pu.id) * 0.08;

      const color =
        pu.kind === 'medkit' ? '#4ADE80' : pu.kind === 'rapid' ? '#38BDF8' : '#FACC15';
      const icon = pu.kind === 'medkit' ? '❤️' : pu.kind === 'rapid' ? '⚡' : '🛡️';
      const label = pu.kind === 'medkit' ? '+15%' : pu.kind === 'rapid' ? 'אש כפולה' : 'מגן';

      ctx.save();
      ctx.translate(cx, cy);
      ctx.strokeStyle = color;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.2 * pulse, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.font = `${Math.round(r * 1.1)}px "Apple Color Emoji", "Segoe UI Emoji", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(icon, 0, 1);

      ctx.font = '800 12px Rubik, sans-serif';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(9, 18, 44, 0.9)';
      ctx.strokeText(label, 0, r * 1.55);
      ctx.fillStyle = color;
      ctx.fillText(label, 0, r * 1.55);
      ctx.restore();
    }

    // 3. Draw opponent target reticles
    (['left', 'right'] as PlayerSide[]).forEach((side) => {
      const tgt = this.targets[side];
      const shooterSide: PlayerSide = side === 'left' ? 'right' : 'left';
      const isLockedByShooter = this.rifles[shooterSide].lockedOn;
      const tx = tgt.x * width;
      const ty = tgt.y * height;
      const r = Math.max(22, Math.min(34, Math.min(width, height) * 0.048));

      ctx.save();
      ctx.translate(tx, ty);

      if (!tgt.hasLiveHand) {
        ctx.fillStyle = isLockedByShooter ? 'rgba(244, 63, 94, 0.32)' : 'rgba(148, 163, 184, 0.25)';
        ctx.strokeStyle = isLockedByShooter ? '#FB7185' : 'rgba(226, 232, 240, 0.65)';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(0, -r * 0.35, r * 0.36, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.beginPath();
        ctx.roundRect(-r * 0.52, r * 0.05, r * 1.04, r * 0.85, r * 0.35);
        ctx.fill();
        ctx.stroke();
      }

      const ringColor = isLockedByShooter
        ? '#EF4444'
        : side === 'left'
        ? 'rgba(56, 189, 248, 0.45)'
        : 'rgba(250, 204, 21, 0.45)';
      ctx.strokeStyle = ringColor;
      ctx.lineWidth = isLockedByShooter ? 4 : 2;
      ctx.beginPath();
      ctx.arc(0, 0, r * (isLockedByShooter ? 1.28 : 1.05), 0, Math.PI * 2);
      ctx.stroke();

      if (isLockedByShooter) {
        const arm = r * 1.55;
        ctx.beginPath();
        ctx.moveTo(-arm, 0);
        ctx.lineTo(-r * 0.85, 0);
        ctx.moveTo(r * 0.85, 0);
        ctx.lineTo(arm, 0);
        ctx.moveTo(0, -arm);
        ctx.lineTo(0, -r * 0.85);
        ctx.moveTo(0, r * 0.85);
        ctx.lineTo(0, arm);
        ctx.stroke();
      }

      ctx.restore();
    });

    // 4. Draw rifles (pickup pad or equipped + laser sight + ammo badge)
    (['left', 'right'] as PlayerSide[]).forEach((side) => {
      const rifle = this.rifles[side];
      const oppSide: PlayerSide = side === 'left' ? 'right' : 'left';
      const oppTarget = this.targets[oppSide];
      const dir = side === 'left' ? 1 : -1;
      const gunLen = Math.max(64, Math.min(96, width * 0.072));

      if (rifle.state === 'pickup') {
        const px = rifle.pickupX * width;
        const py = (rifle.pickupY + Math.sin(rifle.bobPhase) * 0.012) * height;
        const pulse = 1 + Math.sin(now * 0.01) * 0.08;
        const accent = side === 'left' ? '#38BDF8' : '#FACC15';

        ctx.save();
        ctx.translate(px, py);

        ctx.strokeStyle = accent;
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.arc(0, 0, gunLen * 0.68 * pulse, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = side === 'left' ? 'rgba(56, 189, 248, 0.18)' : 'rgba(250, 204, 21, 0.18)';
        ctx.fill();

        this.drawRifleSprite(ctx, gunLen, dir, side, 0, false, false);

        ctx.font = '800 13px Rubik, sans-serif';
        ctx.textAlign = 'center';
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = 'rgba(9, 18, 44, 0.92)';
        ctx.strokeText('תפוס רובה!', 0, gunLen * 0.88);
        ctx.fillStyle = accent;
        ctx.fillText('תפוס רובה!', 0, gunLen * 0.88);

        ctx.restore();
        return;
      }

      const gx = (rifle.x - dir * rifle.recoil * 0.014) * width;
      const gy = rifle.y * height;
      const barrelTipX = gx + dir * (gunLen * 0.64);
      const barrelTipY = gy - gunLen * 0.08;

      if (rifle.ammo > 0 && rifle.reloadingTimer === 0) {
        const laserEndX = rifle.lockedOn ? oppTarget.x * width : side === 'left' ? width * 0.88 : width * 0.12;
        ctx.save();
        if (rifle.lockedOn) {
          ctx.strokeStyle = rifle.rapidTimer > 0 ? 'rgba(56, 189, 248, 0.9)' : 'rgba(239, 68, 68, 0.82)';
          ctx.lineWidth = rifle.rapidTimer > 0 ? 5 : 4;
          ctx.beginPath();
          ctx.moveTo(barrelTipX, barrelTipY);
          ctx.lineTo(laserEndX, barrelTipY);
          ctx.stroke();
        } else {
          ctx.setLineDash([8, 8]);
          ctx.strokeStyle =
            side === 'left' ? 'rgba(56, 189, 248, 0.38)' : 'rgba(250, 204, 21, 0.38)';
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.moveTo(barrelTipX, barrelTipY);
          ctx.lineTo(laserEndX, barrelTipY);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.restore();
      }

      ctx.save();
      ctx.translate(gx, gy);
      this.drawRifleSprite(ctx, gunLen, dir, side, rifle.muzzleFlash, true, rifle.rapidTimer > 0);

      // Crisp inline ammo counter right under the gun
      ctx.font = '800 12px Fredoka, Rubik, sans-serif';
      ctx.textAlign = 'center';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(9, 18, 44, 0.92)';
      const ammoTxt = rifle.reloadingTimer > 0 ? '🔄 טוען...' : `${rifle.ammo}/${rifle.maxAmmo}`;
      ctx.strokeText(ammoTxt, 0, gunLen * 0.55);
      ctx.fillStyle = rifle.ammo === 0 ? '#FB923C' : rifle.rapidTimer > 0 ? '#38BDF8' : '#FFFFFF';
      ctx.fillText(ammoTxt, 0, gunLen * 0.55);
      ctx.restore();
    });

    // 5. Draw flying tracer bullets
    for (const b of this.bullets) {
      const bx = b.x * width;
      const by = b.y * height;
      const tailX = (b.x - Math.sign(b.vx) * 0.048) * width;

      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = b.isRapid ? '#38BDF8' : b.ownerSide === 'left' ? '#38BDF8' : '#FACC15';
      ctx.lineWidth = b.isRapid ? 8 : 7;
      ctx.beginPath();
      ctx.moveTo(tailX, by);
      ctx.lineTo(bx, by);
      ctx.stroke();

      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(tailX + Math.sign(b.vx) * 10, by);
      ctx.lineTo(bx, by);
      ctx.stroke();

      ctx.fillStyle = '#FEF08A';
      ctx.beginPath();
      ctx.arc(bx, by, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 6. Particles & floating popups
    for (const p of this.particles) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, p.alpha);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    for (const pop of this.popups) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, pop.alpha);
      ctx.font = '800 32px Fredoka, Rubik, sans-serif';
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

  private drawRifleSprite(
    ctx: CanvasRenderingContext2D,
    len: number,
    dir: number,
    side: PlayerSide,
    muzzleFlash: number,
    withGripHand: boolean,
    isRapid: boolean
  ): void {
    const accent = isRapid ? '#38BDF8' : side === 'left' ? '#38BDF8' : '#FACC15';

    ctx.save();
    ctx.scale(dir, 1);

    ctx.fillStyle = '#334155';
    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(-len * 0.56, -len * 0.1);
    ctx.lineTo(-len * 0.24, -len * 0.1);
    ctx.lineTo(-len * 0.24, len * 0.08);
    ctx.lineTo(-len * 0.58, len * 0.16);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#1E293B';
    ctx.beginPath();
    ctx.moveTo(len * 0.04, len * 0.05);
    ctx.lineTo(len * 0.16, len * 0.05);
    ctx.lineTo(len * 0.22, len * 0.28);
    ctx.lineTo(len * 0.09, len * 0.3);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#475569';
    ctx.beginPath();
    ctx.roundRect(-len * 0.14, len * 0.04, len * 0.14, len * 0.24, 4);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#1E293B';
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.roundRect(-len * 0.26, -len * 0.14, len * 0.62, len * 0.2, 5);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = accent;
    ctx.fillRect(-len * 0.18, -len * 0.06, len * 0.44, len * 0.05);

    ctx.fillStyle = '#0F172A';
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(-len * 0.1, -len * 0.25, len * 0.26, len * 0.1, 4);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#EF4444';
    ctx.beginPath();
    ctx.arc(len * 0.15, -len * 0.2, len * 0.032, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#94A3B8';
    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(len * 0.35, -len * 0.11, len * 0.3, len * 0.07, 3);
    ctx.fill();
    ctx.stroke();

    if (withGripHand) {
      ctx.fillStyle = '#FDE68A';
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.roundRect(-len * 0.16, len * 0.02, len * 0.18, len * 0.16, 6);
      ctx.fill();
      ctx.stroke();
    }

    if (muzzleFlash > 0.05) {
      const tipX = len * 0.66;
      const tipY = -len * 0.075;
      const fSize = len * (0.28 + muzzleFlash * 0.24);
      ctx.globalAlpha = muzzleFlash;
      ctx.fillStyle = isRapid ? '#38BDF8' : '#F97316';
      ctx.beginPath();
      ctx.moveTo(tipX, tipY - fSize * 0.45);
      ctx.lineTo(tipX + fSize * 1.15, tipY);
      ctx.lineTo(tipX, tipY + fSize * 0.45);
      ctx.lineTo(tipX + fSize * 0.35, tipY - fSize * 0.65);
      ctx.lineTo(tipX + fSize * 0.35, tipY + fSize * 0.65);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#FEF9C3';
      ctx.beginPath();
      ctx.arc(tipX + fSize * 0.25, tipY, fSize * 0.28, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }
}
