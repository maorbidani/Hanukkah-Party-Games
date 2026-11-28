import { soundEngine } from '../audio/soundEngine';
import { PlayerScores, PlayerSide } from '../types/game';
import { MotionDetector } from '../vision/motionDetector';

interface CatalogItem {
  id: string;
  label: string;
  emoji: string;
  isHanukkah: boolean;
}

interface HuntSlotItem extends CatalogItem {
  slotIndex: number;
  nx: number;
  ny: number;
  mustExitHandFirst: boolean;
}

interface PlayerHuntBoard {
  items: HuntSlotItem[];
  roundTimer: number; // 5.0s countdown per set
  handGraceTimer: number; // brief grace on fresh board so resting hand doesn't instant-pick
  roundNumber: number;
}

interface BurstParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  alpha: number;
}

interface FloatingFeedback {
  x: number;
  y: number;
  text: string;
  color: string;
  alpha: number;
  vy: number;
}

const HANUKKAH_ITEMS: CatalogItem[] = [
  { id: 'menorah', label: 'חנוכייה', emoji: '🕎', isHanukkah: true },
  { id: 'dreidel', label: 'סביבון', emoji: '🌀', isHanukkah: true },
  { id: 'sufganiyah', label: 'סופגנייה', emoji: '🍩', isHanukkah: true },
  { id: 'gelt', label: 'דמי חנוכה', emoji: '🪙', isHanukkah: true },
  { id: 'oiljug', label: 'כד שמן', emoji: '🏺', isHanukkah: true },
  { id: 'candle', label: 'נר חנוכה', emoji: '🕯️', isHanukkah: true },
  { id: 'latke', label: 'לביבה', emoji: '🥞', isHanukkah: true },
  { id: 'magendavid', label: 'מגן דוד', emoji: '✡️', isHanukkah: true },
];

const DECOY_ITEMS: CatalogItem[] = [
  { id: 'apple', label: 'תפוח', emoji: '🍎', isHanukkah: false },
  { id: 'ball', label: 'כדורגל', emoji: '⚽', isHanukkah: false },
  { id: 'car', label: 'מכונית', emoji: '🚗', isHanukkah: false },
  { id: 'sun', label: 'שמש', emoji: '☀️', isHanukkah: false },
  { id: 'book', label: 'ספר', emoji: '📖', isHanukkah: false },
  { id: 'tree', label: 'עץ', emoji: '🌳', isHanukkah: false },
  { id: 'banana', label: 'בננה', emoji: '🍌', isHanukkah: false },
  { id: 'dog', label: 'כלב', emoji: '🐶', isHanukkah: false },
  { id: 'house', label: 'בית', emoji: '🏠', isHanukkah: false },
  { id: 'bike', label: 'אופניים', emoji: '🚲', isHanukkah: false },
  { id: 'clock', label: 'שעון', emoji: '⏰', isHanukkah: false },
  { id: 'umbrella', label: 'מטרייה', emoji: '☂️', isHanukkah: false },
  { id: 'icecream', label: 'גלידה', emoji: '🍦', isHanukkah: false },
  { id: 'watermelon', label: 'אבטיח', emoji: '🍉', isHanukkah: false },
  { id: 'key', label: 'מפתח', emoji: '🔑', isHanukkah: false },
  { id: 'rocket', label: 'טיל', emoji: '🚀', isHanukkah: false },
  { id: 'flower', label: 'פרח', emoji: '🌸', isHanukkah: false },
  { id: 'guitar', label: 'גיטרה', emoji: '🎸', isHanukkah: false },
  { id: 'camera', label: 'מצלמה', emoji: '📷', isHanukkah: false },
  { id: 'glasses', label: 'משקפיים', emoji: '👓', isHanukkah: false },
];

// Clean 2x3 symmetric grid inside each player's half (center slot removed so items never collide)
const SLOT_LAYOUT: Array<{ relX: number; ny: number }> = [
  { relX: 0.27, ny: 0.25 },
  { relX: 0.73, ny: 0.25 },
  { relX: 0.27, ny: 0.49 },
  { relX: 0.73, ny: 0.49 },
  { relX: 0.27, ny: 0.73 },
  { relX: 0.73, ny: 0.73 },
];

const ROUND_DURATION_SEC = 5.0;

function shuffleArray<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export class HanukkahHuntGame {
  private boards: Record<PlayerSide, PlayerHuntBoard> = {
    left: this.createBoard('left', null, null),
    right: this.createBoard('right', null, null),
  };
  private particles: BurstParticle[] = [];
  private popups: FloatingFeedback[] = [];

  private createBoard(
    side: PlayerSide,
    handPos: { normX: number; normY: number } | null,
    prevHanukkahId: string | null
  ): PlayerHuntBoard {
    const hanukkahPool = HANUKKAH_ITEMS.filter((it) => it.id !== prevHanukkahId);
    const chosenHanukkah = hanukkahPool[Math.floor(Math.random() * hanukkahPool.length)];
    const chosenDecoys = shuffleArray(DECOY_ITEMS).slice(0, 5);
    const mixed = shuffleArray<CatalogItem>([chosenHanukkah, ...chosenDecoys]);

    const halfBase = side === 'left' ? 0 : 0.5;
    const items: HuntSlotItem[] = mixed.map((cat, idx) => {
      const slot = SLOT_LAYOUT[idx];
      const nx = halfBase + slot.relX * 0.5;
      const ny = slot.ny;
      const overlapsHand =
        handPos !== null &&
        Math.abs(handPos.normX - nx) < 0.068 &&
        Math.abs(handPos.normY - ny) < 0.095;
      return {
        ...cat,
        slotIndex: idx,
        nx,
        ny,
        mustExitHandFirst: overlapsHand,
      };
    });

    return {
      items,
      roundTimer: ROUND_DURATION_SEC,
      handGraceTimer: 0.38,
      roundNumber: 1,
    };
  }

  public reset(): void {
    this.boards = {
      left: this.createBoard('left', null, null),
      right: this.createBoard('right', null, null),
    };
    this.particles = [];
    this.popups = [];
  }

  private advanceBoard(side: PlayerSide, motion: MotionDetector): void {
    const prevBoard = this.boards[side];
    const prevHanukkah = prevBoard.items.find((i) => i.isHanukkah)?.id ?? null;
    const handPos = motion.getPrimaryHandPos(side);
    const nextBoard = this.createBoard(side, handPos, prevHanukkah);
    nextBoard.roundNumber = prevBoard.roundNumber + 1;
    this.boards[side] = nextBoard;
  }

  private spawnBurst(xPx: number, yPx: number, isCorrect: boolean): void {
    const count = isCorrect ? 26 : 12;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + Math.random() * 0.3;
      const sp = isCorrect ? 90 + Math.random() * 220 : 60 + Math.random() * 120;
      this.particles.push({
        x: xPx,
        y: yPx,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - 30,
        size: isCorrect ? 4 + Math.random() * 4.5 : 3 + Math.random() * 3,
        color: isCorrect
          ? i % 3 === 0
            ? '#FFFFFF'
            : i % 2 === 0
            ? '#FACC15'
            : '#4ADE80'
          : '#FB7185',
        alpha: 1,
      });
    }

    this.popups.push({
      x: xPx,
      y: yPx - 24,
      text: isCorrect ? '+1 חנוכה! 🎉' : 'לא שייך לחנוכה!',
      color: isCorrect ? '#4ADE80' : '#FB7185',
      alpha: 1,
      vy: -65,
    });
  }

  public update(
    dt: number,
    width: number,
    height: number,
    motion: MotionDetector,
    scores: PlayerScores
  ): boolean {
    let scoreChanged = false;
    const cardRadius = Math.max(22, Math.min(width * 0.044, height * 0.088));
    const rx = (cardRadius * 1.18) / Math.max(1, width);
    const ry = (cardRadius * 1.18) / Math.max(1, height);

    (['left', 'right'] as PlayerSide[]).forEach((side) => {
      const board = this.boards[side];
      board.roundTimer -= dt;
      if (board.handGraceTimer > 0) {
        board.handGraceTimer = Math.max(0, board.handGraceTimer - dt);
      }

      // Every 5 seconds automatically swap to a fresh set of 6 objects
      if (board.roundTimer <= 0) {
        this.advanceBoard(side, motion);
        return;
      }

      const handPos = motion.getPrimaryHandPos(side);

      // Release slot lock once the hand leaves that slot
      for (const item of board.items) {
        if (item.mustExitHandFirst) {
          const stillInside =
            handPos !== null &&
            Math.abs(handPos.normX - item.nx) < rx * 1.1 &&
            Math.abs(handPos.normY - item.ny) < ry * 1.1;
          if (!stillInside) {
            item.mustExitHandFirst = false;
          }
        }
      }

      // Check player click/tap OR intentional hand selection on any of the 6 items
      for (const item of board.items) {
        const result = motion.checkIntentionalSelect(side, item.nx, item.ny, rx, ry);
        if (!result.hit) continue;

        // For touchless webcam hands, respect initial grace & resting-hand exit lock;
        // explicit mouse/touch clicks register immediately!
        if (result.viaHand && (board.handGraceTimer > 0 || item.mustExitHandFirst)) {
          continue;
        }

        if (item.isHanukkah) {
          scores[side] += 1;
          scoreChanged = true;
          soundEngine.playCoinCollect();
          this.spawnBurst(item.nx * width, item.ny * height, true);
        } else {
          soundEngine.playWrongTorch();
          this.spawnBurst(item.nx * width, item.ny * height, false);
        }

        // Pressing any item immediately advances to the next set of 6 items
        this.advanceBoard(side, motion);
        break;
      }
    });

    const activeParticles: BurstParticle[] = [];
    for (const p of this.particles) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 240 * dt;
      p.alpha -= 1.8 * dt;
      if (p.alpha > 0.02) activeParticles.push(p);
    }
    this.particles = activeParticles;

    const activePopups: FloatingFeedback[] = [];
    for (const pop of this.popups) {
      pop.y += pop.vy * dt;
      pop.alpha -= 1.25 * dt;
      if (pop.alpha > 0.02) activePopups.push(pop);
    }
    this.popups = activePopups;

    return scoreChanged;
  }

  public draw(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    const halfW = width * 0.5;
    const cardRadius = Math.max(22, Math.min(width * 0.044, height * 0.088));
    const emojiSize = Math.round(cardRadius * 1.12);
    const labelSize = Math.max(10, Math.min(14, Math.round(cardRadius * 0.34)));

    (['left', 'right'] as PlayerSide[]).forEach((side) => {
      const board = this.boards[side];
      const centerX = (side === 'left' ? 0.25 : 0.75) * width;

      // Draw all 6 items with identical neutral styling so Hanukkah item isn't color-spoiled
      for (const item of board.items) {
        const cx = item.nx * width;
        const cy = item.ny * height;

        ctx.save();
        ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
        ctx.strokeStyle = 'rgba(226, 232, 240, 0.78)';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(cx, cy, cardRadius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Crisp emoji centered slightly upward inside circle
        ctx.font = `${emojiSize}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(item.emoji, cx, cy - cardRadius * 0.14);

        // Clear Hebrew object name below emoji
        ctx.font = `700 ${labelSize}px Rubik, sans-serif`;
        ctx.fillStyle = '#F8FAFC';
        ctx.fillText(item.label, cx, cy + cardRadius * 0.54, cardRadius * 1.75);
        ctx.restore();
      }

      // 5-second set countdown bar at bottom of player's half
      const barW = Math.min(230, halfW * 0.64);
      const barH = 10;
      const bx = centerX - barW * 0.5;
      const by = height - 28;
      const pct = Math.max(0, Math.min(1, board.roundTimer / ROUND_DURATION_SEC));

      ctx.save();
      ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.75)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(bx, by, barW, barH, 5);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = pct > 0.35 ? '#38BDF8' : '#FB7185';
      if (pct > 0.01) {
        ctx.beginPath();
        ctx.roundRect(bx + 2, by + 2, (barW - 4) * pct, barH - 4, 3);
        ctx.fill();
      }

      const promptSize = Math.max(11, Math.min(15, Math.round(halfW * 0.036)));
      ctx.font = `800 ${promptSize}px Rubik, sans-serif`;
      ctx.textAlign = 'center';
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(9, 18, 44, 0.9)';
      const prompt = `לחצו על חפץ של חנוכה! (${Math.max(0, board.roundTimer).toFixed(1)} ש׳)`;
      ctx.strokeText(prompt, centerX, by - 10, halfW * 0.9);
      ctx.fillStyle = '#FEF08A';
      ctx.fillText(prompt, centerX, by - 10, halfW * 0.9);
      ctx.restore();
    });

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
      ctx.font = '800 28px Fredoka, Rubik, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 5;
      ctx.strokeStyle = 'rgba(9, 18, 44, 0.9)';
      ctx.strokeText(pop.text, pop.x, pop.y);
      ctx.fillStyle = pop.color;
      ctx.fillText(pop.text, pop.x, pop.y);
      ctx.restore();
    }
  }
}
