import { clamp } from '../radar/radar-math';

export interface PolarPoint {
  x: number;
  y: number;
}

/**
 * コンパス角（北/上=0°, 時計回り正）を SVG 直交座標へ変換する。
 */
export function polarToSvg(
  cx: number,
  cy: number,
  radius: number,
  compassDeg: number
): PolarPoint {
  const rad = ((compassDeg - 90) * Math.PI) / 180;
  return {
    x: cx + radius * Math.cos(rad),
    y: cy + radius * Math.sin(rad),
  };
}

/**
 * 外周セクター用の円弧リング（ドーナツの1区画）の SVG path を生成する。
 */
export function describeSectorRingPath(
  cx: number,
  cy: number,
  innerRadius: number,
  outerRadius: number,
  startDeg: number,
  endDeg: number
): string {
  const span = Math.max(endDeg - startDeg, 0.1);
  const largeArc = span > 180 ? 1 : 0;

  const outerStart = polarToSvg(cx, cy, outerRadius, startDeg);
  const outerEnd = polarToSvg(cx, cy, outerRadius, endDeg);
  const innerEnd = polarToSvg(cx, cy, innerRadius, endDeg);
  const innerStart = polarToSvg(cx, cy, innerRadius, startDeg);

  return [
    `M ${outerStart.x.toFixed(2)} ${outerStart.y.toFixed(2)}`,
    `A ${outerRadius} ${outerRadius} 0 ${largeArc} 1 ${outerEnd.x.toFixed(2)} ${outerEnd.y.toFixed(2)}`,
    `L ${innerEnd.x.toFixed(2)} ${innerEnd.y.toFixed(2)}`,
    `A ${innerRadius} ${innerRadius} 0 ${largeArc} 0 ${innerStart.x.toFixed(2)} ${innerStart.y.toFixed(2)}`,
    'Z',
  ].join(' ');
}

/**
 * 中心 (cx, cy) から伸びる扇形（ウェッジ）の SVG path を生成する。
 * halfAngleDeg が小さいほど鋭角（高集中度）、大きいほど鈍角（低集中度・不確定）になる。
 */
export function describeWedgePath(
  cx: number,
  cy: number,
  radius: number,
  centerDeg: number,
  halfAngleDeg: number
): string {
  const clampedHalf = clamp(halfAngleDeg, 1, 179);
  const startDeg = centerDeg - clampedHalf;
  const endDeg = centerDeg + clampedHalf;
  const largeArc = clampedHalf * 2 > 180 ? 1 : 0;

  const start = polarToSvg(cx, cy, radius, startDeg);
  const end = polarToSvg(cx, cy, radius, endDeg);

  return [
    `M ${cx.toFixed(2)} ${cy.toFixed(2)}`,
    `L ${start.x.toFixed(2)} ${start.y.toFixed(2)}`,
    `A ${radius} ${radius} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`,
    'Z',
  ].join(' ');
}

/**
 * 360°境界（例: 359° -> 1°）で CSS transition が逆回転しないよう、
 * 前回の連続角度から最短経路となる連続角度へ展開する。
 */
export function unwrapAngleDeg(previousDeg: number, targetDeg: number): number {
  const diff = ((((targetDeg - previousDeg) % 360) + 540) % 360) - 180;
  return previousDeg + diff;
}

/**
 * 正規化強度 (0..1) からヒートマップ色（青シアン → 黄 → 赤橙）を返す。
 */
export function sectorHeatColor(normalized: number): string {
  const t = clamp(normalized, 0, 1);
  const hue = Math.round(210 - t * 198); // 210°(青) → 12°(赤橙)
  const sat = Math.round(78 + t * 16);
  const light = Math.round(44 + t * 12);
  return `hsl(${hue}, ${sat}%, ${light}%)`;
}

/**
 * 正規化強度 (0..1) からセクター不透明度を返す。
 */
export function sectorHeatOpacity(normalized: number): number {
  const t = clamp(normalized, 0, 1);
  return Number((0.26 + t * 0.68).toFixed(3));
}
