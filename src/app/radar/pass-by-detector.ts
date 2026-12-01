import {
  BearingEstimate,
  DEFAULT_PASS_BY_CONFIG,
  PassByConfig,
  PassByEstimate,
  PassByState,
  SignalTrend,
} from './radar.models';
import { angleDiff, median, wrapAngle } from './radar-math';

interface RecentRead {
  timestampSec: number;
  dbm: number;
}

/**
 * 単体ハンディ（特に指向性アンテナを持つ UHF RFID）向けの
 * 「通り過ぎ（オーバーシュート）」検知ステートマシン。
 *
 * 【Superfind の設計思想との整合】
 * - 証拠なしに推定方位 bearingRad を強制的に +180° 書き換えない。
 * - 「強ピーク接近 → 方位一定のまま一定時間途絶／急落」という複数条件を満たしたときだけ
 *   `overshot` 状態と背面ガイド方位 `turnBackBearingRad` を返す。
 * - ユーザーが実際に振り返り始めたら `shouldClearBearing = true` を通知し、
 *   通り過ぎ前の古い方位セクターをクリアして再スキャンを即座に収束させる。
 * - 一時遮蔽だっただけで同じ正面方向から強信号が戻れば即座に通常状態へ復帰する。
 */
export class PassByDetector {
  private readonly config: Required<PassByConfig>;
  private state: PassByState = 'none';
  private recentReads: RecentRead[] = [];

  private peakTimestampSec: number | null = null;
  private peakRssiDbm: number | null = null;
  private peakHeadingRad: number | null = null;
  private maxHeadingDriftRad = 0;
  private dropStartSec: number | null = null;
  private lastReadSec: number | null = null;

  private hasResetOnTurnBack = false;
  private turnBackResets = 0;

  constructor(config: Partial<PassByConfig> = {}, defaultNearPeakDbm = -50.0) {
    this.config = {
      ...DEFAULT_PASS_BY_CONFIG,
      ...config,
      nearPeakDbm: config.nearPeakDbm ?? defaultNearPeakDbm,
    };
  }

  reset(): void {
    this.state = 'none';
    this.recentReads = [];
    this.peakTimestampSec = null;
    this.peakRssiDbm = null;
    this.peakHeadingRad = null;
    this.maxHeadingDriftRad = 0;
    this.dropStartSec = null;
    this.lastReadSec = null;
    this.hasResetOnTurnBack = false;
    this.turnBackResets = 0;
  }

  /**
   * ローカルRSSI観測を投入する。
   * 通り過ぎ検知後に振り返って再捕捉した場合は通常追跡へ復帰する。
   */
  onObservation(
    dbm: number,
    timestampSec: number,
    headingRad: number,
    trend: SignalTrend,
    bearing: BearingEstimate | null,
    bearingConfidenceThreshold: number
  ): void {
    if (!Number.isFinite(dbm) || !Number.isFinite(timestampSec)) {
      return;
    }

    this.lastReadSec = timestampSec;
    this.recentReads.push({ timestampSec, dbm });
    this.pruneRecent(timestampSec);

    // 振り返りリセット後に新しい観測が戻ってきたら overshot を解除して通常追跡へ
    if (this.state === 'overshot' && this.hasResetOnTurnBack) {
      this.disarm();
    }

    const strongCount = this.countStrongReads(timestampSec);
    const baselineDbm = this.baselineBefore(timestampSec);
    const isStrong = dbm >= this.config.nearPeakDbm;

    // 通り過ぎ疑い中に同じ正面方向で強い信号が戻ったら一時遮蔽だったと判断し復帰
    if (this.state === 'overshot') {
      if (isStrong && strongCount >= this.config.minPeakSamples) {
        this.armAt(dbm, timestampSec, headingRad);
      }
      return;
    }

    // 方位確定済みなら「おおよそ正面方向へ進んでいるか」を確認
    const isForwardAligned =
      bearing === null ||
      bearing.confidence < bearingConfidenceThreshold ||
      Math.abs(angleDiff(headingRad, bearing.bearingRad)) <=
        this.config.maxForwardBearingDiffRad;

    const hasApproachRise =
      trend === 'warmer' ||
      (baselineDbm !== null && dbm - baselineDbm >= this.config.minRiseDb) ||
      this.state === 'armed' ||
      (strongCount >= this.config.minPeakSamples + 1 &&
        dbm >= this.config.nearPeakDbm + 5.0);

    if (
      isStrong &&
      strongCount >= this.config.minPeakSamples &&
      hasApproachRise &&
      isForwardAligned
    ) {
      this.armAt(dbm, timestampSec, headingRad);
      return;
    }

    // armed 中にピークから急落した場合、急落開始時刻を記録（途絶だけでなく急落にも対応）
    if (this.state === 'armed' && this.peakRssiDbm !== null) {
      if (dbm <= this.peakRssiDbm - this.config.suddenDropDb) {
        if (this.dropStartSec === null) {
          this.dropStartSec = timestampSec;
        }
      } else {
        this.dropStartSec = null;
      }
    }
  }

  /**
   * 端末方位の変化と経過時間を評価する。
   * 通り過ぎ後にユーザーが振り返り始めた場合は `{ shouldClearBearing: true }` を返す。
   */
  evaluate(
    nowSec: number,
    headingRad: number
  ): { estimate: PassByEstimate; shouldClearBearing: boolean } {
    let shouldClearBearing = false;

    if (this.state === 'armed' && this.peakHeadingRad !== null && this.peakTimestampSec !== null) {
      const drift = Math.abs(angleDiff(this.peakHeadingRad, headingRad));
      if (drift > this.maxHeadingDriftRad) {
        this.maxHeadingDriftRad = drift;
      }

      if (this.maxHeadingDriftRad > this.config.maxHeadingDriftRad) {
        // ユーザーが横に振ってビームから外しただけ → 通り過ぎではない
        this.disarm();
      } else if (nowSec - this.peakTimestampSec > this.config.peakMemorySec) {
        // ピーク記憶期限切れ
        this.disarm();
      } else {
        const dropDurationSec = this.computeDropDuration(nowSec);
        if (dropDurationSec >= this.config.dropoutHoldSec) {
          this.state = 'overshot';
          this.hasResetOnTurnBack = false;
        }
      }
    } else if (this.state === 'overshot' && this.peakHeadingRad !== null) {
      const turnAngle = Math.abs(angleDiff(this.peakHeadingRad, headingRad));
      if (turnAngle > this.maxHeadingDriftRad) {
        this.maxHeadingDriftRad = turnAngle;
      }
      if (!this.hasResetOnTurnBack && turnAngle >= this.config.turnBackResetRad) {
        this.hasResetOnTurnBack = true;
        this.turnBackResets += 1;
        shouldClearBearing = true;
      }
    }

    return {
      estimate: this.buildEstimate(nowSec),
      shouldClearBearing,
    };
  }

  /** 状態を変更せずに現在時刻でのスナップショットを返す */
  peek(nowSec: number): PassByEstimate {
    return this.buildEstimate(nowSec);
  }

  // ---- 内部ヘルパー ----

  private armAt(dbm: number, timestampSec: number, headingRad: number): void {
    const prevPeak = this.state === 'armed' ? this.peakRssiDbm : null;
    this.state = 'armed';
    this.peakTimestampSec = timestampSec;
    this.peakRssiDbm = prevPeak !== null ? Math.max(prevPeak, dbm) : dbm;
    this.peakHeadingRad = headingRad;
    this.maxHeadingDriftRad = 0;
    this.dropStartSec = null;
    this.hasResetOnTurnBack = false;
  }

  private disarm(): void {
    this.state = 'none';
    this.peakTimestampSec = null;
    this.peakRssiDbm = null;
    this.peakHeadingRad = null;
    this.maxHeadingDriftRad = 0;
    this.dropStartSec = null;
    this.hasResetOnTurnBack = false;
  }

  private computeDropDuration(nowSec: number): number {
    const silenceSec =
      this.lastReadSec !== null ? Math.max(nowSec - this.lastReadSec, 0) : 0;
    const weakDropSec =
      this.dropStartSec !== null ? Math.max(nowSec - this.dropStartSec, 0) : 0;
    return Math.max(silenceSec, weakDropSec);
  }

  private countStrongReads(nowSec: number): number {
    let count = 0;
    for (let i = this.recentReads.length - 1; i >= 0; i--) {
      const r = this.recentReads[i];
      if (nowSec - r.timestampSec > this.config.peakMemorySec) {
        break;
      }
      if (r.dbm >= this.config.nearPeakDbm) {
        count++;
      }
    }
    return count;
  }

  private baselineBefore(nowSec: number): number | null {
    const older: number[] = [];
    for (const r of this.recentReads) {
      const age = nowSec - r.timestampSec;
      if (age >= 1.5 && age <= 10.0) {
        older.push(r.dbm);
      }
    }
    return median(older);
  }

  private pruneRecent(nowSec: number): void {
    let cut = 0;
    const horizon = Math.max(this.config.peakMemorySec + 6.0, 12.0);
    while (
      cut < this.recentReads.length &&
      nowSec - this.recentReads[cut].timestampSec > horizon
    ) {
      cut++;
    }
    if (cut > 0) {
      this.recentReads.splice(0, cut);
    }
  }

  private buildEstimate(nowSec: number): PassByEstimate {
    const turnBackBearingRad =
      this.state === 'overshot' && this.peakHeadingRad !== null
        ? wrapAngle(this.peakHeadingRad + Math.PI)
        : null;

    return {
      state: this.state,
      peakTimestampSec: this.peakTimestampSec,
      peakRssiDbm: this.peakRssiDbm,
      peakHeadingRad: this.peakHeadingRad,
      turnBackBearingRad,
      headingDriftRad: this.maxHeadingDriftRad,
      dropDurationSec:
        this.state === 'none' ? 0 : this.computeDropDuration(nowSec),
      turnBackResets: this.turnBackResets,
    };
  }
}
