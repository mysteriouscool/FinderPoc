import { Component, OnInit } from '@angular/core';
import {
  angleDiff,
  RadarTrackerService,
  RFID_UHF_PROFILE,
  toRadians,
} from './radar';

type DemoScenario = 'sharp' | 'wide' | 'partial' | 'cold' | 'overshot';

/**
 * 扇形ウェッジ（鋭角・鈍角）・外周セクターヒートマップ・統合Status・通り過ぎ検知の動作確認画面。
 * 実機組み込み時は <app-radar-display [snapshot]="radar.snapshot$ | async"> のみ利用できます。
 */
@Component({
  selector: 'app-root',
  template: `
    <main class="demo-page">
      <header class="demo-header">
        <h1>Superfind RFID Radar UI</h1>
        <p>外周セクターヒートマップ ＋ σ連動ウェッジ ＋ 統合Status（Hot / Cold / PassBy）</p>
      </header>

      <app-radar-display
        [snapshot]="radar.snapshot$ | async"
        [headingIsAbsolute]="false"
        [showDiagnostics]="true"
      ></app-radar-display>

      <section class="demo-controls">
        <div class="control-row">
          <span class="control-label">検証シナリオ:</span>
          <button
            type="button"
            class="btn"
            [class.btn--active]="scenario === 'sharp'"
            (click)="loadScenario('sharp')"
          >
            鋭角（高集中度）
          </button>
          <button
            type="button"
            class="btn"
            [class.btn--active]="scenario === 'wide'"
            (click)="loadScenario('wide')"
          >
            鈍角（反射・分散）
          </button>
          <button
            type="button"
            class="btn"
            [class.btn--active]="scenario === 'partial'"
            (click)="loadScenario('partial')"
          >
            未確定（狭角）
          </button>
          <button
            type="button"
            class="btn"
            [class.btn--active]="scenario === 'cold'"
            (click)="loadScenario('cold')"
          >
            離反中 (Cold)
          </button>
          <button
            type="button"
            class="btn"
            [class.btn--active]="scenario === 'overshot'"
            (click)="loadScenario('overshot')"
          >
            通り過ぎ (PassBy)
          </button>
        </div>

        <div class="control-row">
          <span class="control-label">セクター分割:</span>
          <button
            type="button"
            class="btn"
            [class.btn--active]="sectorCount === 16"
            (click)="setSectorCount(16)"
          >
            16分割 (22.5°)
          </button>
          <button
            type="button"
            class="btn"
            [class.btn--active]="sectorCount === 24"
            (click)="setSectorCount(24)"
          >
            24分割 (15°)
          </button>
        </div>

        <div class="control-row">
          <label class="control-label" for="headingSlider">
            端末の向き: <strong>{{ headingDeg }}°</strong>
          </label>
          <input
            id="headingSlider"
            type="range"
            min="0"
            max="359"
            [value]="headingDeg"
            (input)="onHeadingInput($event)"
            class="slider"
          />
        </div>
      </section>
    </main>
  `,
  styles: [
    `
      :host {
        display: block;
        min-height: 100vh;
        background: #020617;
        color: #e2e8f0;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      }
      .demo-page {
        max-width: 520px;
        margin: 0 auto;
        padding: 20px 16px 36px;
      }
      .demo-header {
        text-align: center;
        margin-bottom: 16px;
      }
      .demo-header h1 {
        margin: 0 0 6px;
        font-size: 20px;
        letter-spacing: 0.02em;
      }
      .demo-header p {
        margin: 0;
        font-size: 12px;
        color: #94a3b8;
      }
      .demo-controls {
        margin-top: 16px;
        padding: 14px;
        border-radius: 14px;
        background: #0f172a;
        border: 1px solid rgba(148, 163, 184, 0.18);
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .control-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
      }
      .control-label {
        font-size: 12px;
        color: #94a3b8;
        min-width: 96px;
      }
      .btn {
        border: 1px solid rgba(148, 163, 184, 0.28);
        background: #1e293b;
        color: #cbd5e1;
        border-radius: 8px;
        padding: 6px 10px;
        font-size: 12px;
        cursor: pointer;
      }
      .btn--active {
        background: rgba(34, 211, 238, 0.18);
        border-color: #22d3ee;
        color: #67e8f9;
        font-weight: 600;
      }
      .slider {
        flex: 1;
        min-width: 160px;
      }
    `,
  ],
})
export class AppComponent implements OnInit {
  scenario: DemoScenario = 'sharp';
  sectorCount = 16;
  headingDeg = 0;
  private simTimeSec = 10;

  constructor(public readonly radar: RadarTrackerService) {}

  ngOnInit(): void {
    this.loadScenario('sharp');
  }

  setSectorCount(sectors: number): void {
    this.sectorCount = sectors;
    this.loadScenario(this.scenario);
  }

  loadScenario(kind: DemoScenario): void {
    this.scenario = kind;
    this.radar.configure(RFID_UHF_PROFILE, {
      bearingSectors: this.sectorCount,
    });
    this.simTimeSec = 1;

    const targetRad = toRadians(55);

    if (kind === 'sharp') {
      this.sweepFull(targetRad, 24, 6, -72);
      this.headingDeg = 0;
      this.radar.setHeading(toRadians(this.headingDeg), this.simTimeSec + 0.1);
    } else if (kind === 'wide') {
      const reflectionRad = toRadians(160);
      for (let deg = 0; deg < 360; deg += 10) {
        const facing = toRadians(deg);
        const primary = Math.max(Math.cos(angleDiff(facing, targetRad)), 0);
        const refl = Math.max(Math.cos(angleDiff(facing, reflectionRad)), 0);
        const rssi = -72 + 12 * primary + 9 * refl;
        this.radar.setHeading(facing, this.simTimeSec);
        for (let k = 0; k < 6; k++) {
          this.simTimeSec += 0.05;
          this.radar.observe({ dbm: rssi, timestampSec: this.simTimeSec });
        }
      }
      this.headingDeg = 0;
      this.radar.setHeading(toRadians(this.headingDeg), this.simTimeSec + 0.1);
    } else if (kind === 'partial') {
      for (let deg = 0; deg <= 75; deg += 15) {
        const facing = toRadians(deg);
        const lobe = Math.max(Math.cos(angleDiff(facing, targetRad)), 0);
        const rssi = -68 + 14 * lobe;
        this.radar.setHeading(facing, this.simTimeSec);
        for (let k = 0; k < 3; k++) {
          this.simTimeSec += 0.05;
          this.radar.observe({ dbm: rssi, timestampSec: this.simTimeSec });
        }
      }
      this.headingDeg = 0;
      this.radar.setHeading(toRadians(this.headingDeg), this.simTimeSec + 0.1);
    } else if (kind === 'cold') {
      // 全周スキャン後に離反してRSSIが弱くなる → status.code === 'colder'
      this.sweepFull(targetRad, 20, 4, -70);
      this.headingDeg = 55;
      this.radar.setHeading(toRadians(this.headingDeg), this.simTimeSec);
      for (let i = 0; i < 4; i++) {
        this.simTimeSec += 0.3;
        this.radar.observe({ dbm: -50, timestampSec: this.simTimeSec });
      }
      this.simTimeSec += 4.5;
      for (let i = 0; i < 4; i++) {
        this.simTimeSec += 0.25;
        this.radar.observe({ dbm: -64, timestampSec: this.simTimeSec });
      }
    } else {
      // 通り過ぎシナリオ: 全周スキャン → 正面(55°)へ接近強ピーク(-43dBm) → 方位一定のまま2秒途絶
      this.sweepFull(targetRad, 18, 4, -72);
      this.headingDeg = 55;
      this.radar.setHeading(toRadians(this.headingDeg), this.simTimeSec);
      for (let i = 0; i < 4; i++) {
        this.simTimeSec += 0.4;
        this.radar.observe({ dbm: -60, timestampSec: this.simTimeSec });
      }
      this.simTimeSec += 2.0;
      for (let i = 0; i < 4; i++) {
        this.simTimeSec += 0.25;
        this.radar.observe({ dbm: -43, timestampSec: this.simTimeSec });
      }
      // 方位55°を維持したまま2秒無受信 → overshot 確定（スライダーを235°へ回すとセクター自動クリアを確認可）
      this.simTimeSec += 2.0;
      this.radar.tick(this.simTimeSec);
    }
  }

  onHeadingInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.headingDeg = Number(input.value);
    this.simTimeSec += 0.05;
    this.radar.setHeading(toRadians(this.headingDeg), this.simTimeSec);
  }

  private sweepFull(
    targetRad: number,
    gainDb: number,
    power: number,
    floorDbm: number
  ): void {
    for (let deg = 0; deg < 360; deg += 10) {
      const facing = toRadians(deg);
      const diff = Math.abs(angleDiff(facing, targetRad));
      const lobe = Math.pow(Math.max(Math.cos(diff), 0), power);
      const rssi = floorDbm + gainDb * lobe;
      this.radar.setHeading(facing, this.simTimeSec);
      for (let k = 0; k < 4; k++) {
        this.simTimeSec += 0.05;
        this.radar.observe({ dbm: rssi, timestampSec: this.simTimeSec });
      }
    }
  }
}
