import {
  ChangeDetectionStrategy,
  Component,
  Input,
  OnChanges,
} from '@angular/core';
import {
  BearingEstimate,
  clamp,
  PassByEstimate,
  RadarSnapshot,
  RadarStatusCode,
  RadarTone,
  toDegrees,
  wrapPositive,
} from '../radar';
import {
  describeSectorRingPath,
  describeWedgePath,
  polarToSvg,
  sectorHeatColor,
  sectorHeatOpacity,
  unwrapAngleDeg,
} from './radar-geometry';

export interface SectorArcView {
  index: number;
  path: string;
  meanDbm: number | null;
  normalized: number | null;
  fill: string;
  fillOpacity: number;
  isPeak: boolean;
  label: string;
}

export type WedgeSpreadLevel = 'sharp' | 'moderate' | 'wide';

@Component({
  selector: 'app-radar-display',
  templateUrl: './radar-display.component.html',
  styleUrls: ['./radar-display.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RadarDisplayComponent implements OnChanges {
  /** RadarTrackerService から渡される最新スナップショット */
  @Input() snapshot: RadarSnapshot | null = null;

  /** この信頼度未満は「未確定」として矢印・扇を描かず探索スイープを表示する */
  @Input() confidenceThreshold = 0.3;

  /** 扇形の最小半角 [deg]（鋭角の下限: 8° = 開き角16°） */
  @Input() minHalfAngleDeg = 8;

  /** 扇形の最大半角 [deg]（鈍角の上限: 70° = 開き角140°） */
  @Input() maxHalfAngleDeg = 70;

  /** 地磁気の真北基準で動作している場合のみ N/E/S/W ラベルを表示 */
  @Input() headingIsAbsolute = false;

  /** sigma / concentration / coverage / significance / passBy の診断パネルを表示するか */
  @Input() showDiagnostics = true;

  // SVG ジオメトリ定数 (viewBox: 0 0 360 360)
  readonly viewBoxSize = 360;
  readonly cx = 180;
  readonly cy = 180;
  readonly heatOuterRadius = 158;
  readonly heatInnerRadius = 132;
  readonly wedgeRadius = 126;
  readonly guideRadii = [44, 84, 124];

  readonly cardinalMarks = [
    { label: 'N', deg: 0, isNorth: true },
    { label: 'E', deg: 90, isNorth: false },
    { label: 'S', deg: 180, isNorth: false },
    { label: 'W', deg: 270, isNorth: false },
  ];

  /** 外周ヒートマップ用セクター配列 */
  sectorArcs: SectorArcView[] = [];

  /** 360°境界で逆回転しない連続回転角（レーダー盤面は -heading で逆回転） */
  roseRotationDeg = 0;
  private hasHeadingInit = false;

  /** 扇形の連続回転角（0°基準の扇形を bearingDeg だけ回転させて滑らかに追従） */
  wedgeRotationDeg = 0;
  private hasWedgeInit = false;

  /** 確定した扇形を描画すべきか（overshot 時は古い正面方位を出さない） */
  isBearingConfident = false;

  /** 通り過ぎ疑い（overshot）状態か */
  isOvershot = false;

  /** 扇形の SVG パス（0°=真上を中心に左右 ±halfAngleDeg 展開） */
  wedgePath = '';

  /** 扇形の半角 [deg]（= clamp(sigmaDeg, minHalfAngleDeg, maxHalfAngleDeg)） */
  wedgeHalfAngleDeg = 30;

  /** 扇形の開き角（鋭角／鈍角の判定用） */
  wedgeSpreadLevel: WedgeSpreadLevel = 'moderate';

  /** confidence に連動した扇の不透明度 */
  wedgeOpacity = 0.7;

  /** 通り過ぎ時の背面ガイド扇（±52° の広角破線ガイド） */
  readonly turnBackGuidePath = describeWedgePath(180, 180, 126, 0, 52);
  turnBackRotationDeg = 180;

  /** 探索中スイープの固定扇パス */
  readonly sweepConePath = describeWedgePath(180, 180, 126, 26, 26);

  ngOnChanges(): void {
    this.recomputeView();
  }

  get bearing(): BearingEstimate | null {
    return this.snapshot?.bearing ?? null;
  }

  get passBy(): PassByEstimate | null {
    return this.snapshot?.passBy ?? null;
  }

  get statusCode(): RadarStatusCode {
    return this.snapshot?.status.code ?? 'idle';
  }

  get statusTone(): RadarTone {
    return this.snapshot?.status.tone ?? 'neutral';
  }

  get statusBadgeText(): string {
    return this.snapshot?.status.label ?? '信号待機中';
  }

  get guidanceText(): string {
    return (
      this.snapshot?.status.guidance ??
      'タグを探しています。ゆっくり周囲へアンテナを向けてください。'
    );
  }

  get isColdState(): boolean {
    return this.statusCode === 'colder';
  }

  get sweptPercent(): number {
    const cov = this.bearing?.coverage ?? this.snapshot?.headingCoverage ?? 0;
    return Math.round(clamp(cov, 0, 1) * 100);
  }

  get bearingDisplayDeg(): number | null {
    if (!this.bearing) {
      return null;
    }
    return Math.round(toDegrees(wrapPositive(this.bearing.bearingRad)));
  }

  get sigmaDisplayDeg(): number | null {
    if (!this.bearing) {
      return null;
    }
    return Math.round(toDegrees(this.bearing.sigmaRad));
  }

  get apertureDisplayDeg(): number {
    return Math.round(this.wedgeHalfAngleDeg * 2);
  }

  get spreadLabel(): string {
    if (this.isOvershot) {
      return '背面ガイド（通り過ぎ疑い）';
    }
    if (!this.isBearingConfident) {
      return '未確定（スキャン継続）';
    }
    if (this.isColdState) {
      return '離反中（Cold）';
    }
    switch (this.wedgeSpreadLevel) {
      case 'sharp':
        return '鋭角（集中度 高）';
      case 'moderate':
        return '中角（絞り込み中）';
      case 'wide':
        return '鈍角（不確定・分散）';
    }
  }

  get passByStateLabel(): string {
    switch (this.passBy?.state) {
      case 'armed':
        return `強ピーク監視中 (${this.passBy.peakRssiDbm?.toFixed(0) ?? '--'} dBm)`;
      case 'overshot':
        return `通り過ぎ疑い (${this.passBy.dropDurationSec.toFixed(1)}s途絶)`;
      default:
        return '通常';
    }
  }

  get trendLabel(): string {
    switch (this.snapshot?.trend) {
      case 'warmer':
        return '▲ 接近 (Hot)';
      case 'colder':
        return '▼ 離反 (Cold)';
      case 'steady':
        return '・ 安定';
      default:
        return '';
    }
  }

  get pulseDurationSec(): number {
    const cue = this.snapshot?.proximityCue;
    if (!cue) {
      return 2.4;
    }
    return Number((1.8 - cue.intensity * 1.35).toFixed(2));
  }

  get roseTransform(): string {
    return `rotate(${this.roseRotationDeg.toFixed(2)}deg)`;
  }

  get wedgeTransform(): string {
    return `rotate(${this.wedgeRotationDeg.toFixed(2)}deg)`;
  }

  get turnBackTransform(): string {
    return `rotate(${this.turnBackRotationDeg.toFixed(2)}deg)`;
  }

  cardinalPos(deg: number): { x: number; y: number } {
    return polarToSvg(this.cx, this.cy, this.heatOuterRadius + 13, deg);
  }

  trackBySector(_index: number, item: SectorArcView): number {
    return item.index;
  }

  private recomputeView(): void {
    const snap = this.snapshot;
    if (!snap) {
      this.sectorArcs = [];
      this.isBearingConfident = false;
      this.isOvershot = false;
      this.wedgePath = '';
      return;
    }

    // 1) 端末の向きに合わせて盤面を逆回転（常に画面上＝端末正面）
    const targetRoseDeg = -toDegrees(snap.userPose.headingRad);
    if (!this.hasHeadingInit) {
      this.roseRotationDeg = targetRoseDeg;
      this.hasHeadingInit = true;
    } else {
      this.roseRotationDeg = unwrapAngleDeg(this.roseRotationDeg, targetRoseDeg);
    }

    // 2) 外周セクターヒートマップを構築
    this.sectorArcs = this.buildSectorArcs(snap.sectorMeans);

    // 3) 通り過ぎ検知（overshot 時は正面の古い確定ウェッジを隠し、背面ガイドを表示）
    this.isOvershot = snap.passBy.state === 'overshot';
    if (this.isOvershot && snap.passBy.turnBackBearingRad !== null) {
      this.turnBackRotationDeg = toDegrees(snap.passBy.turnBackBearingRad);
    }

    // 4) 扇形（sigmaRad による鋭角〜鈍角 & confidence によるゲート判定）
    const bearing = snap.bearing;
    this.isBearingConfident =
      !this.isOvershot &&
      bearing !== null &&
      bearing.confidence >= this.confidenceThreshold;

    if (bearing !== null) {
      const sigmaDeg = toDegrees(bearing.sigmaRad);
      this.wedgeHalfAngleDeg = clamp(
        sigmaDeg,
        this.minHalfAngleDeg,
        this.maxHalfAngleDeg
      );

      const apertureDeg = this.wedgeHalfAngleDeg * 2;
      if (apertureDeg <= 36) {
        this.wedgeSpreadLevel = 'sharp';
      } else if (apertureDeg <= 80) {
        this.wedgeSpreadLevel = 'moderate';
      } else {
        this.wedgeSpreadLevel = 'wide';
      }

      this.wedgePath = describeWedgePath(
        this.cx,
        this.cy,
        this.wedgeRadius,
        0,
        this.wedgeHalfAngleDeg
      );

      const targetBearingDeg = toDegrees(bearing.bearingRad);
      if (!this.hasWedgeInit) {
        this.wedgeRotationDeg = targetBearingDeg;
        this.hasWedgeInit = true;
      } else {
        this.wedgeRotationDeg = unwrapAngleDeg(
          this.wedgeRotationDeg,
          targetBearingDeg
        );
      }

      const confNorm = clamp(
        (bearing.confidence - this.confidenceThreshold) /
          Math.max(1 - this.confidenceThreshold, 0.01),
        0,
        1
      );
      this.wedgeOpacity = Number((0.48 + confNorm * 0.48).toFixed(3));
    } else {
      this.wedgePath = '';
      this.hasWedgeInit = false;
    }
  }

  private buildSectorArcs(
    sectorMeans: ReadonlyArray<number | null>
  ): SectorArcView[] {
    const count = sectorMeans.length;
    if (count === 0) {
      return [];
    }

    let weakest = Infinity;
    let strongest = -Infinity;
    for (const v of sectorMeans) {
      if (v !== null) {
        if (v < weakest) {
          weakest = v;
        }
        if (v > strongest) {
          strongest = v;
        }
      }
    }
    const hasSamples = Number.isFinite(weakest) && Number.isFinite(strongest);
    const span = hasSamples ? Math.max(strongest - weakest, 1.0) : 1.0;

    const sectorSpanDeg = 360 / count;
    const gapDeg = count >= 24 ? 1.2 : 1.8;

    return sectorMeans.map((mean, index) => {
      const startDeg = index * sectorSpanDeg + gapDeg / 2;
      const endDeg = (index + 1) * sectorSpanDeg - gapDeg / 2;
      const path = describeSectorRingPath(
        this.cx,
        this.cy,
        this.heatInnerRadius,
        this.heatOuterRadius,
        startDeg,
        endDeg
      );

      if (mean === null || !hasSamples) {
        return {
          index,
          path,
          meanDbm: null,
          normalized: null,
          fill: 'var(--radar-unswept-fill)',
          fillOpacity: 1,
          isPeak: false,
          label: `Sector ${index}: 未スキャン`,
        };
      }

      const normalized = clamp((mean - weakest) / span, 0, 1);
      const isPeak = strongest - mean <= 0.5 && strongest > weakest;
      return {
        index,
        path,
        meanDbm: mean,
        normalized,
        fill: sectorHeatColor(normalized),
        fillOpacity: sectorHeatOpacity(normalized),
        isPeak,
        label: `Sector ${index}: ${mean.toFixed(1)} dBm`,
      };
    });
  }
}
